import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { withPlannerErrors } from "@/lib/server/planner/http";
import { PlannerError } from "@/lib/server/planner/errors";
import { agentConfigs, agentDesignSessions, agentDesignTurns } from "@/lib/server/planner/db";
import { awaitsDesign, confirmedDesignAnswers, proposeClarifyingQuestions, readInterviewCheckpoint, synthesizeAgentSpec } from "@/lib/server/planner/design-call";
import { requireDesignOwner } from "@/lib/server/planner/design-owner";

interface ClarifyBody {
  sessionId: string;
}

/** Review a design call's answers so far; either ask more, or finish and synthesize the agent's spec. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ agentConfigId: string }> }
) {
  return withPlannerErrors(async () => {
    const { agentConfigId } = await params;
    const body = (await req.json()) as Partial<ClarifyBody>;
    if (!body.sessionId) throw new PlannerError(400, "sessionId is required.");

    const session = await agentDesignSessions.get(body.sessionId);
    if (!session) throw new PlannerError(404, "Design call session not found.");
    if (session.agent_config_id !== agentConfigId) {
      throw new PlannerError(400, "This session does not belong to this agent.");
    }

    const agent = await agentConfigs.get(agentConfigId);
    if (!agent || agent.archived_at) throw new PlannerError(404, "Agent config not found.");
    const { plan } = await requireDesignOwner(req, agent.workforce_plan_id);
    const checkpoint = readInterviewCheckpoint(agent.config);
    if (checkpoint && checkpoint.sessionId !== session.id) {
      throw new PlannerError(409, "Another interview is active for this agent. Reopen it to continue.");
    }
    if (!awaitsDesign(agent)) {
      // The specification was saved but the client may have missed the response.
      if (agent.config?.spec && (checkpoint?.sessionId === session.id || session.status === "completed")) {
        if (session.status !== "completed") {
          await agentDesignSessions.update(session.id, { status: "completed", completed_at: new Date().toISOString() });
        }
        return NextResponse.json({ done: true, agent });
      }
      throw new PlannerError(409, "This agent is no longer awaiting a design interview.");
    }

    const rawTurns = await agentDesignTurns.listBySession(body.sessionId);
    if (rawTurns.length === 0) throw new PlannerError(400, "No answers submitted yet.");

    const turns = Object.entries(confirmedDesignAnswers(rawTurns, checkpoint)).map(([questionId, answer]) => ({ questionId, answer }));
    const answered = new Set(turns.map(t => t.questionId));
    const pending = checkpoint?.questions.filter(q => !answered.has(q.id));
    if (pending?.length) return NextResponse.json({ done: false, sessionId: session.id, questions: pending });

    // Best-effort name lookup, same as /start — not required for clarification to work.
    let agentName = agent.agent_key;
    const agents = (plan?.plan as { agents?: unknown[] } | null)?.agents;
    const proposal = Array.isArray(agents)
      ? (agents.find((a) => (a as { agentKey?: string }).agentKey === agent.agent_key) as
          | { name?: string }
          | undefined)
      : undefined;
    if (proposal?.name) agentName = proposal.name;

    const questions = checkpoint?.round ? [] : await proposeClarifyingQuestions({
      designSessionId: body.sessionId,
      agentName,
      turns,
    });

    if (questions.length === 0) {
      const spec = synthesizeAgentSpec(turns);
      const updatedAgent = await agentConfigs.updateDesign(agent, checkpoint?.revision, {
        config: { ...agent.config, spec }, status: "needs_configuration",
      });
      if (!updatedAgent) throw new PlannerError(409, "The interview changed. Retry to load its latest report.");
      await agentDesignSessions.update(body.sessionId, {
        status: "completed",
        completed_at: new Date().toISOString(),
      });

      return NextResponse.json({ done: true, agent: updatedAgent });
    }

    // A follow-up can revisit an opening topic. Keep both answers in the report.
    const usedIds = new Set([...answered, ...(checkpoint?.questions.map(q => q.id) ?? [])]);
    const followups = questions.map(q => {
      let id = q.id;
      while (usedIds.has(id)) id = `clarify_${id}`;
      usedIds.add(id);
      return { ...q, id };
    });
    const updated = await agentConfigs.updateDesign(agent, checkpoint?.revision, {
      config: { ...agent.config, designInterview: {
        ...checkpoint,
        sessionId: session.id, questions: [...(checkpoint?.questions ?? []), ...followups],
        round: 1, revision: crypto.randomUUID(),
      } },
    });
    if (!updated) throw new PlannerError(409, "The interview changed. Retry to see its latest questions.");
    return NextResponse.json({ done: false, sessionId: body.sessionId, questions: followups });
  });
}
