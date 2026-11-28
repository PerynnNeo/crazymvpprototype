import { NextResponse } from "next/server";
import { withPlannerErrors } from "@/lib/server/planner/http";
import { PlannerError } from "@/lib/server/planner/errors";
import {
  agentConfigs,
  getApprovedCompanyReport,
  agentDesignSessions,
  agentDesignTurns,
} from "@/lib/server/planner/db";
import { awaitsDesign, confirmedDesignAnswers, proposeOpeningQuestions, readInterviewCheckpoint, type DesignInterviewCheckpoint } from "@/lib/server/planner/design-call";
import { requireDesignOwner } from "@/lib/server/planner/design-owner";

async function resume(checkpoint: DesignInterviewCheckpoint) {
  const turns = await agentDesignTurns.listBySession(checkpoint.sessionId);
  const answers = confirmedDesignAnswers(turns, checkpoint);
  return NextResponse.json({ sessionId: checkpoint.sessionId, questions: checkpoint.questions, answers });
}

/** Begin or resume the custom agent's own design interview. */
export async function POST(
  req: Request,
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
    const { plan, companySessionId } = await requireDesignOwner(req, agent.workforce_plan_id);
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
    const agents = plan.plan?.agents;
    const proposal = Array.isArray(agents) ? agents.find(a => a?.agentKey === agent.agent_key) : null;
    const report = companySessionId && await getApprovedCompanyReport(companySessionId);
    const questions = await proposeOpeningQuestions({
      agentConfigId,
      agentName: proposal?.name ?? agent.agent_key,
      agentKey: agent.agent_key,
      proposalReasoning: proposal?.reasoning,
      report: report ? report.report : null,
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
