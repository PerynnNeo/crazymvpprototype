import type { Db, DiscoveryClarificationQuestion, OnboardingSession } from "../contracts";
import { aiandJson } from "./providers/aiand";

type ClarificationResult = {
  mode: "live" | "fixture";
  questions: DiscoveryClarificationQuestion[];
  error?: string;
};

export type AnswerFollowUpResult = {
  mode: "live" | "fixture";
  question: string | null;
  helperText: string;
  examples: string[];
  error?: string;
};

const RESPONSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["questions"],
  properties: {
    questions: {
      type: "array",
      minItems: 0,
      maxItems: 4,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "question", "reason", "helperText", "examples"],
        properties: {
          id: { type: "string" },
          question: { type: "string" },
          reason: { type: "string" },
          helperText: { type: "string" },
          examples: { type: "array", maxItems: 4, items: { type: "string" } },
        },
      },
    },
  },
} as const;

function activeSession(db: Db): OnboardingSession | null {
  const id = db.onboarding.activeSessionId;
  return id ? db.onboarding.sessions[id] ?? null : null;
}

function fallbackQuestions(db: Db): DiscoveryClarificationQuestion[] {
  const session = activeSession(db);
  const onboarding = session?.answers ?? {};
  const interview = db.call.answers;
  const questions: DiscoveryClarificationQuestion[] = [];
  if (!interview.workflow_trigger) questions.push({
    id: "clarify_trigger",
    question: "What is the first real-world event that starts this work?",
    reason: "The workflow needs a reliable starting point before it can be automated.",
    helperText: "Think about what arrives or changes first.",
    examples: ["A customer email arrives", "A booking is requested", "An invoice becomes overdue"],
  });
  if (!interview.workflow_bottleneck) questions.push({
    id: "clarify_bottleneck",
    question: "Which part of the workflow takes the most time or regularly gets stuck?",
    reason: "The report needs a specific bottleneck before it can identify the best automation opportunity.",
    helperText: "Name the step that causes delays, repeated checking, or the most frustration.",
    examples: ["Copying details between tools", "Waiting for customer replies", "Checking availability", "Following up manually"],
  });
  if (!interview.workflow_frequency) questions.push({
    id: "clarify_frequency",
    question: "How often does this workflow happen?",
    reason: "Frequency helps estimate the operational impact of improving it.",
    helperText: "A rough daily, weekly, or monthly estimate is enough.",
    examples: ["Several times a day", "About 20 times a week", "At month end"],
  });
  if (!interview.handoffs && !interview.workflow_tool_switches) questions.push({
    id: "clarify_handoffs",
    question: "Who handles this work next, or which tool do you switch to?",
    reason: "Handoffs and tool switches reveal where information can be lost or work repeated.",
    helperText: "Mention the next person, team, or app involved after the first step.",
    examples: ["Coordinator to technician", "Gmail to Calendar", "Sales to Finance"],
  });
  if (!interview.human_decisions) questions.push({
    id: "clarify_human_boundary",
    question: "Which part should always wait for your approval?",
    reason: "This defines the safety boundary for automation.",
    helperText: "Name a decision, threshold, or exception that should not happen automatically.",
    examples: ["Refunds over $200", "Changing a confirmed booking", "Sending a sensitive customer response"],
  });
  if (!interview.workflow_success) questions.push({
    id: "clarify_success",
    question: "What would make this workflow noticeably better for you?",
    reason: "A measurable human outcome helps Oriant recommend the right level of automation.",
    helperText: "Describe the improvement in everyday business terms.",
    examples: ["Fewer follow-ups", "Same-day replies", "Less copying between tools"],
  });
  if (!onboarding.automation_mode?.value && !interview.automation_level) questions.push({
    id: "clarify_automation_level",
    question: "How much should Oriant handle without asking you each time?",
    reason: "The desired automation level changes the workflow design and approval rules.",
    helperText: "It is fine to choose a cautious starting point.",
    examples: ["Suggest and prepare only", "Act after my approval", "Handle routine cases automatically"],
  });
  return questions.slice(0, 4);
}

export async function generateDiscoveryClarifications(db: Db): Promise<ClarificationResult> {
  const session = activeSession(db);
  if (!session) return { mode: "fixture", questions: [], error: "No active onboarding session was found." };
  const fixture = { questions: fallbackQuestions(db) };
  const result = await aiandJson<typeof fixture>({
    operation: "discovery_clarification_review",
    schemaName: "discovery_clarifications",
    schema: RESPONSE_SCHEMA,
    fixture,
    responseFormat: "json_schema",
    reasoningEffort: "none",
    timeoutMs: 12_000,
    system:
      "You are Oriant's final Discovery Review Agent. Read all onboarding answers and all interview answers. Before the company report, check coverage of the workflow trigger, frequency, main steps, biggest bottleneck, handoffs or tool switches, required inputs, human approval boundaries, desired outcome, and preferred automation level. Decide whether the workflow evidence is clear enough to draft a useful company report. Ask zero to four follow-up questions only when an unclear or conflicting detail would materially affect one of those areas. Do not ask for information already present. Do not ask generic company questions. Return only JSON.",
    user:
      `Onboarding answers:\n${JSON.stringify(Object.fromEntries(Object.entries(session.answers).map(([id, answer]) => [id, answer.value])), null, 2)}\n\n` +
      `Interview answers:\n${JSON.stringify(db.call.answers, null, 2)}\n\n` +
      "If the evidence is sufficient, return {\"questions\":[]}. Otherwise ask only the highest-value clarifications.",
  });
  const questions = Array.isArray(result.data.questions) ? result.data.questions : [];
  const valid = questions.length <= 4 && questions.every((q) => q && q.id && q.question && q.reason && q.helperText && Array.isArray(q.examples));
  if (!valid) return { mode: "fixture", questions: fixture.questions, error: "AI& returned an invalid clarification review." };
  return { mode: result.mode, questions, ...(result.error ? { error: result.error } : {}) };
}

const FOLLOW_UP_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["question", "helperText", "examples"],
  properties: {
    question: { anyOf: [{ type: "string" }, { type: "null" }] },
    helperText: { type: "string" },
    examples: { type: "array", maxItems: 3, items: { type: "string" } },
  },
} as const;

/** Check one answer before the guided call advances to its next card. */
export async function reviewAnswerForFollowUp(
  input: { stage: "onboarding" | "interview"; questionId: string; question: string; answer: string },
): Promise<AnswerFollowUpResult> {
  const fixture = { question: null, helperText: "", examples: [] as string[] };
  const result = await aiandJson<typeof fixture>({
    operation: "discovery_answer_follow_up",
    schemaName: "discovery_answer_follow_up",
    schema: FOLLOW_UP_SCHEMA,
    fixture,
    responseFormat: "json_schema",
    reasoningEffort: "none",
    timeoutMs: 8_000,
    system:
      "You are Oriant's answer quality reviewer inside a guided business discovery call. " +
      "Read the question and the owner's answer, then decide whether one important detail is still missing. " +
      "Return question null when the answer is sufficiently concrete for a workflow report. " +
      "Ask exactly one short follow-up only when the answer is vague, incomplete, or missing a consequential detail such as a trigger, step, handoff, tool, frequency, exception, approval boundary, input, or desired outcome. " +
      "Do not ask generic company questions, do not repeat the original question, and do not ask for documents. Return only JSON.",
    user:
      `Stage: ${input.stage}\nQuestion ID: ${input.questionId}\nQuestion: ${input.question}\nOwner answer: ${input.answer}`,
  });

  const data = result.data as unknown as { question?: unknown; helperText?: unknown; examples?: unknown };
  const question = typeof data.question === "string" && data.question.trim() ? data.question.trim() : null;
  const helperText = typeof data.helperText === "string" ? data.helperText.trim() : "";
  const examples = Array.isArray(data.examples) ? data.examples.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 3) : [];
  return { mode: result.mode, question, helperText, examples, ...(result.error ? { error: result.error } : {}) };
}
