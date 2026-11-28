import type { AgentSpec, ApprovedPlan, WorkflowSpec } from "../plan/types";
import type { ReasonResult, Reasoner } from "../runtime/types";
import type { SandboxScenario } from "../runtime/sandbox/types";
import {
  correctionRequest, dollars, HARBORLINE_AGENT_KEY, HARBORLINE_AGENT_NAME, HARBORLINE_COMPANY,
  invoiceEvidence, reviewInvoice, type InvoiceCase, type InvoicePolicy,
} from "./harborline";

const INTAKE = "invoice-intake";
const OWNER = "user_harborline_leah";
const SEND = "gmail.messages.send";
const READ_MAIL = "gmail.threads.read";
const READ_DRIVE = "google-drive.files.read";
const CHECK_INVOICE = "Match each charge to the signed ticket and paid ledger before preparing any contractor query.";
const FILE_INVOICE = "Collect the bill, signed work ticket and paid-ledger entry for review.";
const EVIDENCE_READS: WorkflowSpec["steps"] = [
  { id: "read-bill", kind: "fetch", instruction: "Read the contractor bill in the accounts inbox.",
    tool: { integrationId: "gmail", operation: READ_MAIL },
    argumentSource: { kind: "literal", values: { q: "label:contractor-invoices", max_results: 10 } } },
  { id: "read-ticket", kind: "fetch", instruction: "Read the signed work tickets and Finance's paid-ledger export.",
    tool: { integrationId: "google-drive", operation: READ_DRIVE },
    argumentSource: { kind: "literal", values: { query: "Calder House contractor invoice records" } } },
];

function policyFor(missingTicket?: string): InvoicePolicy {
  return { requireTicketAndCharge: true, missingTicket: missingTicket === "ask_leah" ? "ask_leah" : "ask_site_manager",
    vendorReply: "leah_approves", payments: "finance_only" };
}

function reviewResult(which: InvoiceCase, policy: InvoicePolicy): ReasonResult {
  const evidence = invoiceEvidence(which);
  const result = reviewInvoice(evidence, policy);
  if (result.decision === "hold") {
    const body = correctionRequest(evidence, result.uncredited, result.correctedBalance);
    return {
      summary: `Hold ${evidence.invoice}. The ${dollars(result.uncredited)} crane lift on ticket 771 was paid on ${evidence.priorInvoice}. Leah must approve the correction request.`,
      data: { recipient_email: "billing@northbank.example", subject: `Correction requested for ${evidence.invoice} · Calder House`, body },
      metrics: { "contractor.queries": 1 },
    };
  }
  const summary = result.decision === "missing"
    ? `Hold ${evidence.invoice} for a signed work ticket. Request the document from ${policy.missingTicket === "ask_leah" ? "Leah" : "the building manager"}.`
    : `Evidence reconciled for ${evidence.invoice}. Finance reviews the balance of ${dollars(result.correctedBalance)}.`;
  return { summary, data: { status: result.decision }, metrics: { "contractor.queries": 0 } };
}

const intakeResult: ReasonResult = {
  summary: "Linked the contractor's bill to the Calder House work order and Finance ledger.",
  data: { property: "Calder House", documents: ["Invoice", "Signed ticket", "Paid ledger"] },
};

export function harborlineReasoner(missingTicket?: string): Reasoner {
  return { async reason({ instruction, context }) {
    if (instruction === FILE_INVOICE) return intakeResult;
    const which = (context.trigger as { invoiceCase?: string } | undefined)?.invoiceCase;
    return reviewResult(which === "missing" || which === "separate" || which === "credited" ? which : "friday", policyFor(missingTicket));
  } };
}

export function harborlinePlan(missingTicket?: string, approvedAt = "2026-11-27T09:00:00.000Z"): ApprovedPlan {
  const instructions = policyFor(missingTicket);
  const agents: AgentSpec[] = [false, true].map(reviewer => {
    const name = reviewer ? HARBORLINE_AGENT_NAME : "Invoice Intake";
    const role = reviewer ? "Checks for previously paid charges and prepares correction requests for Leah." : "Collects contractor invoices and links the supporting records.";
    const id = reviewer ? HARBORLINE_AGENT_KEY : INTAKE;
    return {
      id, version: 1, name, role,
      capabilities: [{ id: `${id}-evidence`, name: reviewer ? "Review contractor charges" : "Collect invoice evidence", description: role,
        backedBy: reviewer ? [READ_MAIL, READ_DRIVE, SEND] : [READ_MAIL, READ_DRIVE] }],
      tools: [
        { integrationId: "gmail", operations: reviewer ? [READ_MAIL, SEND] : [READ_MAIL], purpose: "Read contractor invoices and approval emails.", required: true },
        { integrationId: "google-drive", operations: [READ_DRIVE], purpose: "Read signed work tickets and Finance's paid-ledger export.", required: true },
      ],
      workflows: [{
        id: reviewer ? "review-contractor-invoice" : "collect-invoice-records",
        name: reviewer ? "Review contractor invoice" : "Gather invoice records", enabled: true, description: role,
        trigger: reviewer ? { kind: "event", label: "Invoice packet marked ready for review", integrationId: "gmail", event: "email.label_added", filter: { label: "invoice-review" } } :
          { kind: "event", label: "Contractor invoice arrives", integrationId: "gmail", event: "email.received" },
        steps: [
          ...EVIDENCE_READS,
          { id: reviewer ? "check-lines" : "link-records", kind: "reason", instruction: reviewer ? CHECK_INVOICE : FILE_INVOICE },
          ...(reviewer ? [{ id: "query-contractor", kind: "act" as const, instruction: "Send the contractor correction request approved by Leah.",
            tool: { integrationId: "gmail", operation: SEND }, emptyBatch: { metric: "contractor.queries" } }] : []),
        ],
        output: { kind: reviewer ? "message" : "report", successCriteria: reviewer ? "Every contractor correction request is held for Leah." : "The bill is linked to its supporting evidence." },
        onFailure: { retries: 0, backoffSeconds: 0, onExhausted: "notify_owner" },
      }],
      policy: { operatingMode: "act_after_approval", limits: [], alwaysApprove: reviewer ? [SEND] : [], forbidden: [],
        approvalOwner: OWNER, escalateAfterMins: 60, quietHours: null, maxRunsPerDay: null },
      guidance: { objective: role, businessContext: `${HARBORLINE_COMPANY} manages twelve properties. Finance releases all payments. Missing signed tickets go to ${instructions.missingTicket === "ask_leah" ? "Leah" : "the building manager"}.` },
    };
  });
  return { planId: "harborline-contractor-invoices", organizationId: "org-harborline-presentation", version: 1,
    approvedAt, approvedBy: OWNER, reportVersion: 1, agents, globalPolicy: { forbidden: [], quietHours: null },
    businessOutcomes: [{ id: "reconcile-invoices", name: "Review contractor invoices before Friday's payment run", owner: OWNER, priority: "high",
      agentIds: [INTAKE, HARBORLINE_AGENT_KEY], metrics: [{ id: "review-coverage", metric: "invoice.review_coverage", label: "Invoices with evidence reviewed",
        direction: "increase", baseline: null, target: 100, unit: "%" }] }],
  };
}

export function harborlineScenarios(missingTicket?: string): SandboxScenario[] {
  const invoicePolicy = policyFor(missingTicket);
  const reads = [READ_MAIL, READ_DRIVE];
  const cases: { which: InvoiceCase; name: string; description: string }[] = [
    { which: "friday", name: "Previously paid crane lift", description: "Calder House's $4,800 bill includes the $1,200 lift already paid on ticket 771. Hold the contractor query for Leah." },
    { which: "missing", name: "Missing signed ticket", description: `Keep the bill on hold and request the missing record from ${invoicePolicy.missingTicket === "ask_leah" ? "Leah" : "the building manager"}.` },
    { which: "separate", name: "Separate contractor visit", description: "Equal amounts on different signed tickets should pass to Finance without a contractor query." },
    { which: "credited", name: "Prior payment already credited", description: "A corrected invoice already credits the lift. Leave payment release with Finance." },
  ];
  return [
    ...cases.map(({ which, name, description }): SandboxScenario => ({
      id: `harborline-${which}`, name, description, category: "Contractor invoice review", agentId: HARBORLINE_AGENT_KEY,
      triggerPayload: { invoiceCase: which }, reasonScript: { [CHECK_INVOICE]: reviewResult(which, invoicePolicy) },
      owner: { decision: "leave_pending" }, expect: { finalStatus: which === "friday" ? "awaiting_approval" : "completed",
        approvals: which === "friday" ? 1 : 0, mustCall: reads, mustNotCall: [SEND] },
    })),
    { id: "harborline-intake", name: "Invoice evidence packet", description: "Gather the bill, signed ticket and ledger entry from Gmail and Drive.",
      category: "Invoice intake", agentId: INTAKE, reasonScript: { [FILE_INVOICE]: intakeResult }, owner: { decision: "leave_pending" },
      expect: { finalStatus: "completed", approvals: 0, mustCall: reads, mustNotCall: [SEND] } },
  ];
}
