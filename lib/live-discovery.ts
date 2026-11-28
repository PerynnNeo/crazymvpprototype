import type { CompanyReport } from "./contracts";

/** The call, typed editor and report all use the same discovery vocabulary. */
export const LIVE_FIELDS = [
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

export type LiveField = (typeof LIVE_FIELDS)[number];
export const REQUIRED_LIVE_FIELDS = ["company_name", "repetitive_task", "workflow_steps", "human_decisions"] as const satisfies readonly LiveField[];

export interface LiveDraft {
  revision: number;
  fields: Record<LiveField, string>;
}

export function emptyLiveDraft(): LiveDraft {
  return {
    revision: 0,
    fields: {
      company_name: "", company_intro: "", team_size: "", repetitive_task: "", workflow_trigger: "",
      workflow_steps: "", selected_tools: "", workflow_data_inputs: "", handoffs: "",
      human_decisions: "", workflow_success: "", proposed_work: "",
    },
  };
}

/** Company report evidence stays traceable to the owner's most recent edits. */
export function reportFromDiscoveryNotes(draft: LiveDraft): CompanyReport {
  const f = draft.fields;
  const facts = [
    ["Business", f.company_name], ["Team size", f.team_size], ["Workflow", f.repetitive_task],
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
