import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { withPlannerErrors } from "@/lib/server/planner/http";
import { PlannerError } from "@/lib/server/planner/errors";
import { agentConfigs, agentDesignSessions, agentDesignTurns } from "@/lib/server/planner/db";
import { awaitsDesign, confirmedDesignAnswers, readInterviewCheckpoint } from "@/lib/server/planner/design-call";
import { requireDesignOwner } from "@/lib/server/planner/design-owner";

interface TurnBody {
  sessionId: string;
  questionId: string;
  answer: string;
  source?: "voice" | "typed";
  previousAnswer?: string;
}

/** Record one design-call answer. Fire-and-forget from the caller's side, like the discovery reference. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ agentConfigId: string }> }
) {
  return withPlannerErrors(async () => {
    const { agentConfigId } = await params;
    const body = (await req.json()) as Partial<TurnBody>;

    if (!body.sessionId || !body.questionId || typeof body.answer !== "string" || !body.answer.trim()) {
      throw new PlannerError(400, "sessionId, questionId, and answer are required.");
    }
    if (body.previousAnswer !== undefined && typeof body.previousAnswer !== "string") throw new PlannerError(400, "Provide the previous answer when correcting it.");

    const session = await agentDesignSessions.get(body.sessionId);
    if (!session) throw new PlannerError(404, "Design call session not found.");
    if (session.agent_config_id !== agentConfigId) {
      throw new PlannerError(400, "This session does not belong to this agent.");
    }
    const agent = await agentConfigs.get(agentConfigId);
    if (!agent || agent.archived_at) throw new PlannerError(404, "Agent config not found.");
    await requireDesignOwner(req, agent.workforce_plan_id);
    if (session.status !== "in_progress" || !awaitsDesign(agent)) {
      throw new PlannerError(400, `Design call session is already ${session.status}.`);
    }

    const checkpoint = readInterviewCheckpoint(agent.config);
    if (checkpoint && (checkpoint.sessionId !== session.id || !checkpoint.questions.some(q => q.id === body.questionId))) {
      throw new PlannerError(409, "This question is no longer active. Reopen the interview to continue.");
    }
    if (body.previousAnswer !== undefined || checkpoint?.corrections?.[body.questionId] !== undefined) {
      const turns = await agentDesignTurns.listBySession(session.id);
      const known = confirmedDesignAnswers(turns, checkpoint)[body.questionId];
      const answer = body.answer.trim();
      if (known === answer) return NextResponse.json({ ok: true });
      if (!checkpoint || known === undefined || known !== body.previousAnswer) {
        throw new PlannerError(409, "That answer changed. Reopen the interview to review the latest wording.");
      }
      // Use the same revision as report generation so a simultaneous correction
      // either makes the report or is rejected for owner review.
      const updated = await agentConfigs.updateDesign(agent, checkpoint.revision, { config: {
        ...agent.config, designInterview: { ...checkpoint, revision: crypto.randomUUID(),
          corrections: { ...checkpoint.corrections, [body.questionId]: answer } },
      } });
      if (!updated) throw new PlannerError(409, "The design changed while you were speaking. Reopen the interview to review it.");
      return NextResponse.json({ ok: true });
    }
    const turn = await agentDesignTurns.confirm({
      design_session_id: body.sessionId,
      question_id: body.questionId,
      transcript: body.answer.trim(),
      confirmed_answer: body.answer.trim(),
      source: body.source === "voice" ? "voice" : "typed",
    });
    if (turn.confirmed_answer !== body.answer.trim()) {
      throw new PlannerError(409, "An answer was confirmed in another tab. Reopen the interview to see the saved answer.");
    }
    return NextResponse.json({ ok: true, turn });
  });
}
