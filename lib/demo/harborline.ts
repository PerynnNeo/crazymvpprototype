export const HARBORLINE_COMPANY = "Harborline Property Management";
export const HARBORLINE_AGENT_KEY = "contractor-invoice-reviewer";
export const HARBORLINE_AGENT_NAME = "Contractor Invoice Reviewer";
export const HARBORLINE_COMPANY_RULE = "Leah approves queries to contractors. Finance releases payments.";
export const HARBORLINE_BRIEF = {
  company_name: HARBORLINE_COMPANY,
  company_intro: "Leah manages contractors and building operations across twelve properties.",
  organization_shape: "A team with property operations and Finance.",
  setup_builder: "Leah leads the first workflow.",
  automation_scope: "Start with one recurring task.",
  business_area: "Accounts payable for property maintenance.",
  repetitive_task: "Review contractor invoices before the Friday payment run.",
  workflow_trigger: "A contractor invoice arrives in the accounts inbox.",
  workflow_steps: ["Open the contractor invoice in Gmail.", "Find the signed work ticket in Drive.", "Find the approval for extra work.", "Check the paid-invoice ledger with Finance."].join("\n"),
  selected_tools: "Gmail\nGoogle Drive\nPaid-invoice ledger",
  workflow_data_inputs: "The contractor invoice, signed work ticket, written approval and payment history.",
  handoffs: "The building manager records the work. Leah reviews questions for the contractor. Finance prepares the payment run.",
  human_decisions: HARBORLINE_COMPANY_RULE,
  workflow_success: "Leah can open the evidence for each charge before Friday’s run.",
  proposed_work: "Gather the records and draft a correction request when a charge needs review.",
};
export const HARBORLINE_REASON = "A bill can match the approved job total and still include work that Finance already paid for. Leah decides what evidence puts a bill on hold.";

export const HARBORLINE_QUESTIONS = [
  { id: "objective", question: "What should the reviewer give you before the Friday payment run?", reason: "Define the decision Leah needs to make.", demoAnswer: "Put the bill, signed ticket, approval and payment record together. Show me exactly which lines I need to query." },
  { id: "trigger", question: "Which invoices should enter this review?", reason: "Identify the incoming work.", demoAnswer: "Start when a contractor sends a maintenance invoice to our accounts inbox for one of our twelve buildings." },
  { id: "inputs", question: "Where can we find the records for a job?", reason: "Connect each charge to its source.", demoAnswer: "Read the invoice in Gmail, the signed work ticket and purchase order in Drive, the approval email, and our paid-invoice ledger from Finance." },
  { id: "forbidden", question: "A contractor sends two invoices for the same amount at the same building. Would you hold the second one?", reason: "Learn Leah’s standard for a disputed charge.", demoAnswer: "They might have made two visits. Check the signed work ticket and the actual charge. If we already paid for that same crane lift on that ticket, hold the bill and show me both lines. I approve contractor queries. Only Finance releases payments." },
  { id: "escalation", question: "And if you can’t find the ticket?", reason: "Choose who can resolve missing evidence.", demoAnswer: "Ask the building manager for the signed ticket. I wouldn’t challenge the contractor on a hunch." },
  { id: "success", question: "What would a good review look like on Friday?", reason: "Define what Leah can verify before she approves a query.", demoAnswer: "I can open the two invoice lines, see the ticket and payment, and approve a request for a corrected balance. The bill stays on hold until Finance receives the correction." },
];

export const HARBORLINE_MISSING_TICKET_LABELS = {
  ask_site_manager: "Ask the building manager",
  ask_leah: "Ask Leah",
};
export type MissingTicketAction = keyof typeof HARBORLINE_MISSING_TICKET_LABELS;
export interface InvoicePolicy {
  requireTicketAndCharge: true;
  missingTicket: MissingTicketAction;
  vendorReply: "leah_approves";
  payments: "finance_only";
}

export function isInvoicePolicy(value: unknown): value is InvoicePolicy {
  if (!value || typeof value !== "object") return false;
  const policy = value as Partial<InvoicePolicy>;
  return policy.requireTicketAndCharge === true && (policy.missingTicket === "ask_site_manager" || policy.missingTicket === "ask_leah") &&
    policy.vendorReply === "leah_approves" && policy.payments === "finance_only";
}

/** Suggest the route from the owner's escalation answer only. The reviewer confirms it. */
export function suggestMissingTicketAction(spec: unknown): MissingTicketAction | null {
  if (!spec || typeof spec !== "object") return null;
  const fields = spec as { escalation?: unknown; notes?: { escalation?: unknown } };
  const answer = fields.notes?.escalation ?? fields.escalation;
  if (typeof answer !== "string") return null;
  const site = /\b(?:site|building|property)\s+(?:manager|supervisor|superintendent)\b/i.test(answer);
  const leah = /\b(?:ask|contact|notify|flag|tell|bring|route|send|escalate)\b[^.!?]{0,30}\b(?:leah|me)\b/i.test(answer);
  if (site === leah || /\b(?:don't|don’t|never|do not)\s+(?:ask|contact|notify|send|escalate)\b/i.test(answer)) return null;
  return site ? "ask_site_manager" : "ask_leah";
}

export const INVOICE_CASES = {
  friday: "Friday invoice",
  missing: "Missing signed ticket",
  separate: "Separate contractor visit",
  credited: "Prior payment already credited",
} as const;
export type InvoiceCase = keyof typeof INVOICE_CASES;
export interface WorkLine {
  vendor: string;
  property: string;
  ticket: string | null;
  charge: string;
  amount: number;
}
export interface InvoiceEvidence {
  invoice: string;
  priorInvoice: string;
  repair: number;
  approvedExtra: number;
  invoiceCredit: number;
  current: WorkLine;
  previous: WorkLine;
  priorPaid: boolean;
}

export function invoiceEvidence(example: InvoiceCase): InvoiceEvidence {
  const lift = { vendor: "Northbank Mechanical", property: "Calder House", ticket: "771", charge: "Crane lift · rooftop unit 3", amount: 1200 };
  return {
    invoice: "INV-2048", priorInvoice: "INV-1987", repair: 3600, approvedExtra: 1200,
    invoiceCredit: example === "credited" ? 1200 : 0, priorPaid: true,
    current: { ...lift, ticket: example === "missing" ? null : lift.ticket },
    previous: { ...lift, ticket: example === "separate" ? "762" : lift.ticket },
  };
}

type InvoiceDecision = "hold" | "missing" | "finance";
export function reviewInvoice(evidence: InvoiceEvidence, policy: InvoicePolicy) {
  const { current, previous } = evidence;
  const due = evidence.repair + current.amount - evidence.invoiceCredit;
  const matchingCharge = current.vendor === previous.vendor && current.property === previous.property &&
    current.charge === previous.charge && current.amount === previous.amount;
  const sameTicket = Boolean(current.ticket && previous.ticket && current.ticket === previous.ticket);
  const uncredited = matchingCharge && sameTicket && evidence.priorPaid ? Math.max(0, previous.amount - evidence.invoiceCredit) : 0;
  let decision: InvoiceDecision = "finance";
  if (!current.ticket || (matchingCharge && evidence.priorPaid && !previous.ticket)) decision = "missing";
  else if (uncredited > 0) decision = "hold";
  return { decision, due, uncredited, correctedBalance: due - uncredited, missingTicket: policy.missingTicket };
}

export const dollars = (amount: number) => new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 0,
}).format(amount);

export function correctionRequest(evidence: InvoiceEvidence, uncredited: number, correctedBalance: number) {
  return `Could you send a revised invoice showing the ${dollars(uncredited)} already paid for the crane lift on ticket ${evidence.current.ticket}? Our records show ${dollars(correctedBalance)} remaining.`;
}
