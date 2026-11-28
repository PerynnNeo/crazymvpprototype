import type { CompanyReport } from "./contracts";

/** The call, typed editor and report all use the same discovery vocabulary. */
export const WORKFLOW_FIELDS = [
  "company_name",
  "company_intro",
  "team_size",
  "repetitive_task",
  "workflow_trigger",
  "workflow_steps",
  "selected_tools",
  "workflow_data_inputs",
  "handoffs",
  "human_decisions",
  "workflow_success",
  "proposed_work",
] as const;

export const COMPANY_SETUP_FIELDS = ["organization_shape", "setup_builder", "automation_scope", "business_area"] as const;
export const LIVE_FIELDS = [...WORKFLOW_FIELDS, ...COMPANY_SETUP_FIELDS] as const;
export type LiveField = (typeof LIVE_FIELDS)[number];
export const REQUIRED_LIVE_FIELDS = ["company_name", "repetitive_task", "workflow_steps", "human_decisions"] as const satisfies readonly LiveField[];

export interface LiveDraft {
  revision: number;
  fields: Record<LiveField, string>;
}

export function emptyLiveDraft(saved?: LiveDraft): LiveDraft {
  return {
    revision: saved?.revision ?? 0,
    fields: {
      company_name: "", company_intro: "", team_size: "", repetitive_task: "", workflow_trigger: "",
      workflow_steps: "", selected_tools: "", workflow_data_inputs: "", handoffs: "",
      human_decisions: "", workflow_success: "", proposed_work: "",
      organization_shape: "", setup_builder: "", automation_scope: "", business_area: "",
      ...saved?.fields,
    },
  };
}

/** Match the guided business introduction, followed by its setup, focus and workflow questions. */
export const COMPANY_OPENING = "Tell us briefly about your business.";
type InterviewPhase = "Business" | "Focus" | "Workflow" | "Approvals";
const intakeQuestions = [
  ["company_intro", "Business", COMPANY_OPENING],
  ["company_name", "Business", "What is your company called?"],
  ["organization_shape", "Business", "Are you setting this up on your own or with a team?"],
  ["setup_builder", "Business", "Who will build your first workflow?"],
  ["automation_scope", "Focus", "Would you like to start with one task, focus on one business area, or look across the whole business?"],
  ["business_area", "Focus", "Which part of the business should we focus on first?"],
  ["repetitive_task", "Focus", "Which specific task would you like Oriant to help automate?"],
  ["workflow_steps", "Workflow", "How do you handle that task today, from start to finish?"],
  ["workflow_trigger", "Workflow", "What usually starts this work?"],
  ["selected_tools", "Workflow", "Which tools are used in this workflow?"],
  ["handoffs", "Workflow", "Who handles each part of the work?"],
  ["workflow_data_inputs", "Workflow", "Which records do you check each time?"],
  ["human_decisions", "Approvals", "Which decisions must always stay with a person?"],
  ["proposed_work", "Approvals", "What should Oriant prepare for you?"],
  ["workflow_success", "Approvals", "What would a good outcome look like?"],
] as const satisfies ReadonlyArray<readonly [LiveField, InterviewPhase, string]>;

export function nextCompanyTurn(draft: LiveDraft) {
  // Keep a resumed workflow interview moving even if its earlier format omitted setup fields.
  const alreadyMappingWorkflow = Boolean(draft.fields.repetitive_task && draft.fields.workflow_steps);
  const next = intakeQuestions.find(([field]) =>
    !draft.fields[field]?.trim() && !(alreadyMappingWorkflow && COMPANY_SETUP_FIELDS.some(setup => setup === field)));
  return next ? { field: next[0], phase: next[1], question: next[2] } : null;
}

export function nextCompanyQuestion(draft: LiveDraft): string | null {
  return nextCompanyTurn(draft)?.question ?? null;
}

/** Company report evidence stays traceable to the owner's most recent edits. */
export function reportFromDiscoveryNotes(draft: LiveDraft): CompanyReport {
  const f = draft.fields;
  const facts = [
    ["Business", f.company_name], ["Working with", f.organization_shape], ["Team size", f.team_size],
    ["Workflow builder", f.setup_builder], ["Starting scope", f.automation_scope], ["Focus area", f.business_area], ["Workflow", f.repetitive_task],
    ["Current steps", f.workflow_steps], ["Inputs", f.workflow_data_inputs], ["Handoffs", f.handoffs],
    ["What Oriant may prepare", f.proposed_work], ["Desired outcome", f.workflow_success],
  ].filter(([, value]) => value).map(([k, v]) => ({ k, v }));
  const tools = f.selected_tools.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
  return {
    version: draft.revision, status: "draft",
    exec: [f.company_intro || f.company_name, f.repetitive_task, f.proposed_work].filter(Boolean).join(" · "),
    facts, canvas: [], pain: [],
    processes: [{ name: f.repetitive_task, trigger: f.workflow_trigger || "To confirm",
      systems: tools.join(", "), freq: "To confirm", owner: "To confirm" }],
    systems: tools.map(name => ({ name, use: "Mentioned during discovery", status: "Not connected" })),
    useCases: f.proposed_work ? [{ name: f.proposed_work, trigger: f.workflow_trigger || "To confirm",
      freq: "To confirm", risk: "Medium" }] : [],
    constraints: [f.human_decisions],
    history: [{ v: `v${draft.revision}`, t: "Summary taken directly from your discovery notes" }],
  };
}
