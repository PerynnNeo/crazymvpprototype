import { NextResponse } from "next/server";
import { withPlannerErrors } from "@/lib/server/planner/http";
import { PlannerError } from "@/lib/server/planner/errors";
import {
  agentConfigs,
  workforcePlans,
  getRoleBHandoffById,
  getApprovedCompanyReport,
  agentDesignSessions,
  agentDesignTurns,
} from "@/lib/server/planner/db";
import { awaitsDesign, proposeOpeningQuestions, readInterviewCheckpoint, type DesignInterviewCheckpoint } from "@/lib/server/planner/design-call";
import type { CompanyReport } from "@/lib/contracts";

/** Best-effort — every hop here can legitimately come back empty (no FK backs any of it). */
async function gatherAgentContext(
  workforcePlanId: string,
  agentKey: string
): Promise<{ name?: string; reasoning?: string; report?: CompanyReport | null }> {
  const plan = await workforcePlans.get(workforcePlanId);
  if (!plan) return {};

  const agents = (plan.plan as { agents?: unknown[] } | null)?.agents;
  const proposal = Array.isArray(agents)
    ? (agents.find((a) => (a as { agentKey?: string }).agentKey === agentKey) as
        | { name?: string; reasoning?: string }
        | undefined)
    : undefined;

  const handoff = await getRoleBHandoffById(plan.role_b_handoff_id);
  if (!handoff) return { name: proposal?.name, reasoning: proposal?.reasoning };

  const reportRow = await getApprovedCompanyReport(handoff.session_id);
  return { name: proposal?.name, reasoning: proposal?.reasoning, report: reportRow?.report ?? null };
}

async function resume(checkpoint: DesignInterviewCheckpoint) {
  const turns = await agentDesignTurns.listBySession(checkpoint.sessionId);
  const answers = Object.fromEntries(turns.map(t => [t.question_id, t.confirmed_answer ?? t.transcript ?? ""]));
  return NextResponse.json({ sessionId: checkpoint.sessionId, questions: checkpoint.questions, answers });
}

/** Begin or resume the custom agent's own design interview. */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ agentConfigId: string }> }
) {
  return withPlannerErrors(async () => {
    const { agentConfigId } = await params;

    const agent = await agentConfigs.get(agentConfigId);
    if (!agent || agent.archived_at) throw new PlannerError(404, "Agent config not found.");

    if (agent.agent_type !== "custom") {
      throw new PlannerError(
        400,
        `Agent "${agent.agent_key}" is a preset agent — design calls are only for custom agents.`
      );
    }
    if (!awaitsDesign(agent)) {
      throw new PlannerError(
        400,
        `Agent "${agent.agent_key}" is not awaiting a design call (current status: ${agent.status}).`
      );
    }

    const previous = readInterviewCheckpoint(agent.config);
    if (previous) {
      const session = await agentDesignSessions.get(previous.sessionId);
      if (session?.status === "in_progress" && session.agent_config_id === agentConfigId) return resume(previous);
    }
    // Calls started before checkpoints existed can still contain confirmed turns.
    const inProgress = (await agentDesignSessions.listByAgentConfig(agentConfigId)).find(s => s.status === "in_progress");
    const context = await gatherAgentContext(agent.workforce_plan_id, agent.agent_key);
    const questions = await proposeOpeningQuestions({
      agentConfigId,
      agentName: context.name ?? agent.agent_key,
      agentKey: agent.agent_key,
      proposalReasoning: context.reasoning,
      report: context.report,
    });

    const session = inProgress ?? await agentDesignSessions.create({ agent_config_id: agentConfigId, status: "in_progress" });
    const checkpoint = { sessionId: session.id, questions, round: 0, revision: crypto.randomUUID() };
    const updated = await agentConfigs.updateDesign(agent, previous?.revision, {
      config: { ...agent.config, designInterview: checkpoint }, status: "needs_information",
    });
    if (updated) return resume(checkpoint);
    const latest = await agentConfigs.get(agentConfigId);
    const winner = latest && readInterviewCheckpoint(latest.config);
    if (!inProgress && winner && winner.sessionId !== session.id) await agentDesignSessions.remove(session.id);
    if (winner && latest && awaitsDesign(latest)) return resume(winner);
    throw new PlannerError(409, "This design changed in another tab. Reopen the agent to continue.");
  });
}
