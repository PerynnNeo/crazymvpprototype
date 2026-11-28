import type { CompanyReport } from "../contracts";
import { emptyLiveDraft, LIVE_FIELDS, REQUIRED_LIVE_FIELDS, reportFromDiscoveryNotes, type LiveDraft } from "../live-discovery";
import { AGENT_LIBRARY, LIBRARY_ORDER } from "../mock/fixtures/agent-library";
import { AGENT, APP, OWNER, RECOMMENDED_APP_IDS } from "../mock/fixtures/ids";
import type { AgentConfigExt, AgentSpec, AgentTemplate, WorkforcePlanRow } from "../server/planner/types";
import { isBakehouseRehearsal, isHarborlineRehearsal, rehearsalStateKey } from "./brightpath-client";
import { BAKEHOUSE_AGENT_KEY, BAKEHOUSE_AGENT_NAME, BAKEHOUSE_QUESTIONS, BAKEHOUSE_REASON } from "./bakehouse";
import { HARBORLINE_AGENT_KEY, HARBORLINE_AGENT_NAME, HARBORLINE_QUESTIONS, HARBORLINE_REASON, isInvoicePolicy } from "./harborline";

interface Rehearsal {
  sessionId: string;
  draft: LiveDraft;
  report: CompanyReport | null;
  agents: AgentConfigExt[];
  answers: Record<string, string>;
  planApprovedAt: string | null;
  connectedTools: string[];
}

const recovery = AGENT_LIBRARY[AGENT.recovery];
const specKeys: Record<string, string> = {
  "dq-sr-objective": "objective", "dq-sr-trigger": "trigger", "dq-sr-inputs": "inputs",
  "dq-sr-actions": "forbidden", "dq-sr-escalation": "escalation", "dq-sr-success": "success",
};
const recoveryQuestions = (recovery.designQuestions ?? []).map(q => ({
  id: specKeys[q.id], question: q.question, reason: q.reason, helperText: "", examples: [], demoAnswer: q.answer,
}));

function initialRehearsal(): Rehearsal {
  return { sessionId: crypto.randomUUID(), draft: emptyLiveDraft(), report: null, agents: [], answers: {},
    planApprovedAt: null, connectedTools: isHarborlineRehearsal() ? [APP.googleDrive] : RECOMMENDED_APP_IDS.filter(tool => tool !== APP.gmail) };
}

const templates: AgentTemplate[] = LIBRARY_ORDER.filter(id => AGENT_LIBRARY[id].source === "preset").map(id => {
  const def = AGENT_LIBRARY[id];
  return {
    id: `brightpath-template-${id}`, key: id, name: def.name, description: def.role, category: "Operations",
    template_files: {}, created_at: "", config_schema: { properties: {
      operating_mode: { type: "string", description: "How much work this agent performs before approval." },
      approval_owner: { type: "string", description: "The person who reviews decisions." },
    } },
  };
});
const inboxTemplate: AgentTemplate = {
  ...templates[0], id: "bakehouse-template-inbox", key: "order-intake", name: "Order Intake",
  description: "Extract the customer, box count and requested delivery time from an order email.",
};
const invoiceTemplate: AgentTemplate = {
  ...templates[0], id: "harborline-template-invoice-intake", key: "invoice-intake", name: "Invoice Intake",
  description: "Collect the vendor invoice, signed ticket, approved work and payment history before Friday’s payment run.",
};
const bakery = { owner: "Maya", intake: inboxTemplate, reviewer: { agentKey: BAKEHOUSE_AGENT_KEY, name: BAKEHOUSE_AGENT_NAME, reasoning: BAKEHOUSE_REASON },
  questions: BAKEHOUSE_QUESTIONS, tools: [APP.gmail, APP.googleDrive],
  missing: ["Which boxes are reserved for the counter?", "When must a delivery promise wait for Maya?"] };
const harborline = { owner: "Leah", intake: invoiceTemplate, reviewer: { agentKey: HARBORLINE_AGENT_KEY, name: HARBORLINE_AGENT_NAME, reasoning: HARBORLINE_REASON },
  questions: HARBORLINE_QUESTIONS, tools: ["Gmail", "Google Drive", "Finance payment ledger"],
  missing: ["How do we distinguish a repeated charge from a second visit?", "Who supplies a missing signed work ticket?"] };
function workflow() {
  return isHarborlineRehearsal() ? harborline : isBakehouseRehearsal() ? bakery : null;
}
function workflowAgents(company: typeof bakery | typeof harborline) {
  const { intake, reviewer } = company;
  return [{ agentKey: intake.key, name: intake.name, reasoning: intake.description }, reviewer];
}

function requiredTools(id: string) {
  return AGENT_LIBRARY[id].integrations.map(tool => tool.integrationId).filter(tool => RECOMMENDED_APP_IDS.includes(tool));
}

function planRow(state: Rehearsal): WorkforcePlanRow {
  const company = workflow();
  return {
    id: `plan-${state.sessionId}`, role_b_handoff_id: state.sessionId, organization_id: `org-${state.sessionId}`,
    status: state.planApprovedAt ? "approved" : "draft", approved_at: state.planApprovedAt,
    version: 1, current_version: 1, created_at: state.report?.approvedAt ?? "",
    plan: { agents: company ? workflowAgents(company) : LIBRARY_ORDER.map(id => ({
      agentKey: id, name: AGENT_LIBRARY[id].name, reasoning: AGENT_LIBRARY[id].customProposal?.whyCustom ?? AGENT_LIBRARY[id].role,
    })) },
  };
}

function makeRoster(state: Rehearsal): AgentConfigExt[] {
  const company = workflow();
  if (company) return workflowAgents(company).map(({ agentKey }) => {
    const custom = agentKey === company.reviewer.agentKey;
    return { id: `${state.sessionId}-${agentKey}`, workforce_plan_id: planRow(state).id, agent_key: agentKey,
      template_id: custom ? undefined : company.intake.id, agent_type: custom ? "custom" : "preset",
      created_at: state.report?.approvedAt ?? "", status: custom ? "needs_information" : "configured",
      required_tools: custom || company === harborline ? company.tools : [APP.gmail],
      config: custom ? { companyApprovalRule: state.report?.constraints.join("\n"), designProposal: {
        whyCustom: company.reviewer.reasoning, missingInformation: company.missing,
      } } : { operating_mode: "draft_only", approval_owner: company.owner } };
  });
  return LIBRARY_ORDER.map(id => {
    const def = AGENT_LIBRARY[id];
    const template = templates.find(item => item.key === id);
    return { id: `${state.sessionId}-${id}`, workforce_plan_id: planRow(state).id, agent_key: id,
      template_id: template?.id, agent_type: def.source, created_at: state.report?.approvedAt ?? "",
      status: template ? "configured" : "needs_information", required_tools: requiredTools(id),
      config: template ? { operating_mode: def.defaultConfig.operatingMode, approval_owner: def.defaultConfig.approvalOwner } :
        { designProposal: def.customProposal, companyApprovalRule: state.report?.constraints.join("\n") } };
  });
}

function reportState(state: Rehearsal) {
  return { report: state.report, revision: state.draft.revision, sessionId: state.sessionId };
}

function draftState(state: Rehearsal) {
  return { draft: state.draft, approvedRevision: state.report?.status === "approved" ? state.report.version : null,
    preparedRevision: state.report?.version ?? null };
}

type Body = Record<string, unknown>;
const error = (message: string, status = 400) => Response.json({ error: message }, { status });

function discovery(state: Rehearsal, resource: string, method: string, body: Body): Response {
  if (resource === "draft") {
    if (method === "GET" || method === "POST") return Response.json(draftState(state));
    if (method !== "PATCH" || !body.changes || typeof body.changes !== "object") return error("Provide a draft update.");
    if (state.report?.status === "approved" || body.baseRevision !== state.draft.revision) {
      return Response.json({ ...draftState(state), error: "Review the current discovery brief first." }, { status: 409 });
    }
    for (const key of LIVE_FIELDS) {
      const value = (body.changes as Body)[key];
      if (typeof value === "string") state.draft.fields[key] = value.trim();
    }
    state.draft.revision++;
    state.report = null;
    return Response.json(draftState(state));
  }
  if (resource !== "report") return error("The rehearsal uses the prepared company conversation.", 404);
  if (method === "GET") return Response.json(reportState(state));
  if (method !== "POST" || body.revision !== state.draft.revision) return error("Review the current discovery brief first.", 409);
  if (body.action === "prepare") {
    if (REQUIRED_LIVE_FIELDS.some(field => !state.draft.fields[field])) return error("Complete the required discovery notes first.", 422);
    state.report ??= reportFromDiscoveryNotes(state.draft);
  } else if (body.action === "approve" && state.report) {
    if (state.report.status !== "approved") {
      state.report = { ...state.report, status: "approved", approvedBy: workflow()?.owner ?? OWNER.name, approvedAt: new Date().toISOString() };
      state.agents = makeRoster(state);
    }
  } else return error("Prepare the company report before approving it.", 409);
  return Response.json(reportState(state));
}

function invoiceSources(inputs: string) {
  return [
    /\bgmail\b/i.test(inputs) && "Gmail",
    /\b(?:google\s+)?drive\b/i.test(inputs) && "Google Drive",
    /\bledger\b|\bpayment (?:record|history)/i.test(inputs) && "Finance payment ledger",
  ].filter(Boolean).join(", ") || inputs;
}
function designSpec(answers: Record<string, string>): AgentSpec {
  const actions = answers.forbidden.split(/(?<=[.!?])\s+/);
  const restricted = actions.filter(line => /\b(never|cannot|must not|approv(?:e|al|ed)|permission)\b/i.test(line));
  const permitted = actions.filter(line => !restricted.includes(line));
  const tools = ["HubSpot", "QuickBooks", "Slack", "Gmail", "WhatsApp", "Google Calendar", "Google Drive"]
    .filter(name => answers.inputs.toLowerCase().includes(name.toLowerCase()));
  return { objective: answers.objective, trigger: answers.trigger, inputs: answers.inputs,
    tools: isHarborlineRehearsal() ? invoiceSources(answers.inputs) : tools.join(", ") || answers.inputs,
    rules: permitted.join(" ") || answers.forbidden, forbidden: restricted.join(" ") || answers.forbidden,
    notes: { escalation: answers.escalation }, success: answers.success };
}

function configureAgent(state: Rehearsal, agentId: string, action: string, body: Body) {
  const questions = workflow()?.questions ?? recoveryQuestions;
  const agent = state.agents.find(item => item.id === agentId);
  if (!agent) return error("This agent is outside the current rehearsal.", 404);
  if (state.planApprovedAt) return error("This workforce plan has already been approved.", 409);
  if (action === "configure") {
    if (agent.status === "needs_information") return error("Complete the design interview first.", 409);
    if (agent.agent_type === "custom" && (!body.spec || typeof body.spec !== "object")) return error("Review this agent's design report first.");
    if (agent.agent_key === HARBORLINE_AGENT_KEY && !isInvoicePolicy(body.invoicePolicy)) {
      return error("Review the charge evidence, missing-ticket owner and payment boundary before approving the reviewer.", 422);
    }
    if (agent.agent_key === BAKEHOUSE_AGENT_KEY) {
      const policy = body.orderPolicy as { walkInReserve?: number; ownerApprovesSplit?: boolean } | undefined;
      if (typeof policy?.walkInReserve !== "number" || !Number.isSafeInteger(policy.walkInReserve) || policy.walkInReserve < 0 || policy.ownerApprovesSplit !== true) {
        return error("Confirm a whole-number walk-in reserve and owner review for split deliveries before approval.", 422);
      }
    }
    agent.config = { ...agent.config, ...body };
    agent.status = "configured";
    return Response.json({ agent });
  }
  if (agent.agent_type !== "custom") return error("Only custom agents have a design interview.");
  const sessionId = `design-${agentId}`;
  if (action === "design-call/start" && agent.status === "needs_information") {
    return Response.json({ sessionId, questions, answers: state.answers });
  }
  if (body.sessionId !== sessionId) return error("Reopen this agent's design interview.", 409);
  if (action === "design-call/clarify" && agent.status !== "needs_information") return Response.json({ done: true, agent });
  if (agent.status !== "needs_information") return error("The design interview is already complete.", 409);
  if (action === "design-call/turn") {
    if (!questions.some(q => q.id === body.questionId) || typeof body.answer !== "string" || !body.answer.trim()) return error("Enter your answer before confirming.");
    const id = String(body.questionId);
    const answer = body.answer.trim();
    const known = state.answers[id];
    if (known !== answer && known !== body.previousAnswer) return error("That answer changed. Review the current wording first.", 409);
    state.answers[id] = answer;
    return Response.json({ ok: true });
  }
  if (action === "design-call/clarify") {
    const missing = questions.filter(q => !state.answers[q.id]);
    if (missing.length) return Response.json({ done: false, sessionId, questions: missing });
    agent.config.spec = designSpec(state.answers);
    agent.status = "needs_configuration";
    return Response.json({ done: true, agent });
  }
  return error("Unknown agent action.", 404);
}

function route(state: Rehearsal, path: string[], method: string, body: Body): Response {
  const [area, id, action] = path;
  if (area === "state") return Response.json({ state: { phase: state.planApprovedAt ? "plan_approved" :
    state.report?.status === "approved" ? "report_approved" : "onboarding", report: state.report } });
  if (area === "onboarding" && id === "live") return discovery(state, action, method, body);
  if (state.report?.status !== "approved") return error("Approve your company report before opening Planner.", 409);
  const plan = planRow(state);
  const company = workflow();
  if (area === "planner") {
    if (id === "context" && method === "GET") return Response.json({ organizationId: plan.organization_id, sessionId: state.sessionId,
      roleBHandoffId: state.sessionId, plan, agents: state.agents, templates: company ? [company.intake] : templates });
    if (id === "agent" && method === "POST") return configureAgent(state, action, path.slice(3).join("/"), body);
    if (id !== plan.id) return error("This plan is outside the current rehearsal.", 404);
    if (action === "approve" && method === "POST") {
      if (state.agents.some(a => a.status !== "configured")) return error("Complete the outstanding agent design before approval.", 409);
      state.planApprovedAt ??= new Date().toISOString();
      return Response.json({ plan: planRow(state) });
    }
    if (action === "cost-estimate" && method === "GET") {
      const perAgent = state.agents.map((a, index) => ({ agentConfigId: a.id, monthlyCostUsd: [12, 9, 8, 6][index] }));
      return Response.json({ perAgent, totalMonthlyLlmCostUsd: perAgent.reduce((sum, row) => sum + row.monthlyCostUsd, 0) });
    }
  }
  if (area === "integrations" && id === plan.organization_id && state.planApprovedAt) {
    // Finance shares its read-only paid-invoice ledger through the approved Drive folder.
    const connections = isHarborlineRehearsal() ? [APP.gmail, APP.googleDrive] : RECOMMENDED_APP_IDS;
    const tools = connections.map(toolKey => ({ toolKey,
      status: state.connectedTools.includes(toolKey) ? "connected" : "not_connected", provider: "rehearsal",
      neededByAgents: state.agents.filter(a => isHarborlineRehearsal() || a.required_tools?.includes(toolKey)).map(a => AGENT_LIBRARY[a.agent_key]?.name ?? (company && workflowAgents(company).find(b => b.agentKey === a.agent_key)?.name)),
    })).filter(tool => tool.neededByAgents.length);
    if (!action && method === "GET") return Response.json({ plan, tools });
    if (tools.some(tool => tool.toolKey === action) && path[3] === "connect" && method === "POST") {
      if (!state.connectedTools.includes(action)) state.connectedTools.push(action);
      return Response.json({ status: "connected" });
    }
  }
  return error("This action is outside this workspace.", 404);
}

/** Read after the lazy import completes. Mutations and the write happen in one JS turn. */
export function respondToRehearsal(input: string, init?: RequestInit): Response {
  const path = new URL(input, window.location.origin).pathname;
  if (!path.startsWith("/api/")) return error("Unknown rehearsal request.", 404);
  const stateKey = rehearsalStateKey();
  const raw = sessionStorage.getItem(stateKey);
  const state: Rehearsal = raw ? JSON.parse(raw) : initialRehearsal();
  state.draft = emptyLiveDraft(state.draft);
  // Preserve the same workspace when reopening earlier versions of the presentation.
  if (isHarborlineRehearsal()) {
    for (const agent of state.agents) {
      if (agent.required_tools?.includes(APP.quickbooks) || agent.required_tools?.includes(APP.gmail)) {
        agent.required_tools = harborline.tools;
        const spec = agent.config.spec;
        if (spec && typeof spec === "object" && "tools" in spec && spec.tools === "Gmail" && state.answers.inputs) {
          spec.tools = invoiceSources(state.answers.inputs);
        }
      }
    }
  }
  const body = typeof init?.body === "string" ? JSON.parse(init.body) as Body : {};
  const response = route(state, path.slice(5).split("/"), init?.method ?? "GET", body);
  if (response.ok) sessionStorage.setItem(stateKey, JSON.stringify(state));
  return response;
}
