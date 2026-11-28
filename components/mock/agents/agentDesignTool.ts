import { LiveDelegations, type ToolCall } from "@/components/live-discovery/liveDelegations";
import type { DesignCallQuestion } from "@/lib/server/planner/design-call";

export type InterviewQuestion = DesignCallQuestion & { demoAnswer?: string };
export type InterviewSession = { sessionId: string; questions: InterviewQuestion[]; answers: Record<string, string> };

type Snapshot = { order: number; answers: Record<string, string> };

/** Only the design interview can accept this tool. Approval stays on the review screen. */
export function agentDesignTool(initial: InterviewSession, io: {
  send(event: object): void;
  warn(message: string): void;
  save(id: string, answer: string, previousAnswer?: string): Promise<void>;
  publish(session: InterviewSession): void;
}) {
  let answers = { ...initial.answers };
  const lastWrite = new Map<string, number>();
  const nextQuestion = () => {
    const next = initial.questions.find(q => !answers[q.id]);
    return next ? { id: next.id, question: next.question } : null;
  };
  return new LiveDelegations<Snapshot>({
    origin: order => ({ order, answers }), send: io.send, warn: io.warn,
    async apply(tool: ToolCall, origin) {
      if (tool.name !== "confirm_design_answer") throw new Error("Unknown design tool.");
      const { questionId, answer: raw } = JSON.parse(tool.arguments);
      if (!initial.questions.some(q => q.id === questionId) || typeof raw !== "string" || !raw.trim() || raw.length > 4000) {
        throw new Error("Invalid design answer.");
      }
      const answer = raw.trim();
      const previous = answers[questionId];
      if (previous === answer) return { status: "saved", questionId, nextQuestion: nextQuestion() };
      if (!previous && questionId !== nextQuestion()?.id) {
        return { status: "awaiting_answer", nextQuestion: nextQuestion() };
      }
      const written = lastWrite.get(questionId);
      if ((written !== undefined && written > origin.order) || (written === undefined && previous !== origin.answers[questionId])) {
        return { status: "newer_answer_kept", questionId, answer: previous, nextQuestion: nextQuestion() };
      }
      await io.save(questionId, answer, previous);
      answers = { ...answers, [questionId]: answer };
      lastWrite.set(questionId, origin.order);
      io.publish({ ...initial, answers });
      return { status: "saved", questionId, answer, nextQuestion: nextQuestion() };
    },
  });
}
