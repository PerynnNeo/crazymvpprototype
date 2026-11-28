import { PROGRESS_PHASES, type NavSection, type ProgressPhase } from "../mock/state-machine";

const invoiceDesk = "/app/harborline/invoices";

// Build, run and the owner's decision share a desk that preserves the invoice in view.
export const invoiceSections: NavSection[] = [
  { id: "discovery", label: "Discovery", route: "/app/onboarding", min: "not_started", children: [] },
  { id: "plan", label: "Plan", route: "/app/planner", min: "planning", children: [] },
  { id: "invoices", label: "Invoice desk", route: invoiceDesk, min: "plan_approved", children: [] },
];

export const invoiceProgress: ProgressPhase[] = [
  ...PROGRESS_PHASES.slice(0, 4),
  { id: "test", label: "Test", route: invoiceDesk, activeFrom: "sandbox_ready", doneAt: "validation_review" },
  { id: "decision", label: "Decision", route: invoiceDesk, activeFrom: "validation_review", doneAt: "ready_to_activate" },
];
