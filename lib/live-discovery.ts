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
