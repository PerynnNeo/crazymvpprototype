import type { CompanyReport } from "../contracts";
import { emptyLiveDraft, LIVE_FIELDS, REQUIRED_LIVE_FIELDS, reportFromDiscoveryNotes, type LiveDraft } from "../live-discovery";
import { AGENT_LIBRARY, LIBRARY_ORDER } from "../mock/fixtures/agent-library";
import { AGENT, APP, OWNER, RECOMMENDED_APP_IDS } from "../mock/fixtures/ids";
import type { AgentConfigExt, AgentSpec, AgentTemplate, WorkforcePlanRow } from "../server/planner/types";
import { isBakehouseRehearsal, REHEARSAL_STATE } from "./brightpath-client";
import { BAKEHOUSE_AGENT_KEY, BAKEHOUSE_AGENT_NAME, BAKEHOUSE_QUESTIONS, BAKEHOUSE_REASON } from "./bakehouse";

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
    planApprovedAt: null, connectedTools: RECOMMENDED_APP_IDS.filter(tool => tool !== APP.gmail) };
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
const bakeryAgents = [
  { agentKey: inboxTemplate.key, name: inboxTemplate.name, reasoning: inboxTemplate.description },
  { agentKey: BAKEHOUSE_AGENT_KEY, name: BAKEHOUSE_AGENT_NAME, reasoning: BAKEHOUSE_REASON },
];

function requiredTools(id: string) {
  return AGENT_LIBRARY[id].integrations.map(tool => tool.integrationId).filter(tool => RECOMMENDED_APP_IDS.includes(tool));
}

function planRow(state: Rehearsal): WorkforcePlanRow {
  return {
    id: `plan-${state.sessionId}`, role_b_handoff_id: state.sessionId, organization_id: `org-${state.sessionId}`,
    status: state.planApprovedAt ? "approved" : "draft", approved_at: state.planApprovedAt,
    version: 1, current_version: 1, created_at: state.report?.approvedAt ?? "",
    plan: { agents: isBakehouseRehearsal() ? bakeryAgents : LIBRARY_ORDER.map(id => ({
      agentKey: id, name: AGENT_LIBRARY[id].name, reasoning: AGENT_LIBRARY[id].customProposal?.whyCustom ?? AGENT_LIBRARY[id].role,
    })) },
  };
}

function makeRoster(state: Rehearsal): AgentConfigExt[] {
  if (isBakehouseRehearsal()) return bakeryAgents.map(({ agentKey }) => {
    const custom = agentKey === BAKEHOUSE_AGENT_KEY;
    return { id: `${state.sessionId}-${agentKey}`, workforce_plan_id: planRow(state).id, agent_key: agentKey,
      template_id: custom ? undefined : inboxTemplate.id, agent_type: custom ? "custom" : "preset",
      created_at: state.report?.approvedAt ?? "", status: custom ? "needs_information" : "configured",
      required_tools: custom ? [APP.gmail, APP.googleDrive] : [APP.gmail],
      config: custom ? { companyApprovalRule: state.report?.constraints.join("\n"), designProposal: {
        whyCustom: BAKEHOUSE_REASON, missingInformation: ["Which boxes are reserved for the counter?", "When must a delivery promise wait for Maya?"],
      } } : { operating_mode: "draft_only", approval_owner: "Maya" } };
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
      state.report = { ...state.report, status: "approved", approvedBy: isBakehouseRehearsal() ? "Maya" : OWNER.name, approvedAt: new Date().toISOString() };
      state.agents = makeRoster(state);
    }
  } else return error("Prepare the company report before approving it.", 409);
  return Response.json(reportState(state));
}

function designSpec(answers: Record<string, string>): AgentSpec {
  const actions = answers.forbidden.split(/(?<=[.!?])\s+/);
  const restricted = actions.filter(line => /\b(never|cannot|must not|approv(?:e|al|ed)|permission)\b/i.test(line));
  const permitted = actions.filter(line => !restricted.includes(line));
  const tools = ["HubSpot", "QuickBooks", "Slack", "Gmail", "WhatsApp", "Google Calendar", "Google Drive"]
    .filter(name => answers.inputs.toLowerCase().includes(name.toLowerCase()));
  return { objective: answers.objective, trigger: answers.trigger, inputs: answers.inputs, tools: tools.join(", ") || answers.inputs,
    rules: permitted.join(" ") || answers.forbidden, forbidden: restricted.join(" ") || answers.forbidden,
    notes: { escalation: answers.escalation }, success: answers.success };
}

function configureAgent(state: Rehearsal, agentId: string, action: string, body: Body) {
  const questions = isBakehouseRehearsal() ? BAKEHOUSE_QUESTIONS : recoveryQuestions;
  const agent = state.agents.find(item => item.id === agentId);
  if (!agent) return error("This agent is outside the current rehearsal.", 404);
  if (state.planApprovedAt) return error("This workforce plan has already been approved.", 409);
  if (action === "configure") {
    if (agent.status === "needs_information") return error("Complete the design interview first.", 409);
    if (agent.agent_type === "custom" && (!body.spec || typeof body.spec !== "object")) return error("Review this agent's design report first.");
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
  if (area === "planner") {
    if (id === "context" && method === "GET") return Response.json({ organizationId: plan.organization_id, sessionId: state.sessionId,
      roleBHandoffId: state.sessionId, plan, agents: state.agents, templates: isBakehouseRehearsal() ? [inboxTemplate] : templates });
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
    const tools = RECOMMENDED_APP_IDS.map(toolKey => ({ toolKey,
      status: state.connectedTools.includes(toolKey) ? "connected" : "not_connected", provider: "rehearsal",
      neededByAgents: state.agents.filter(a => a.required_tools?.includes(toolKey)).map(a => AGENT_LIBRARY[a.agent_key]?.name ?? bakeryAgents.find(b => b.agentKey === a.agent_key)?.name),
    })).filter(tool => tool.neededByAgents.length);
    if (!action && method === "GET") return Response.json({ plan, tools });
    if (tools.some(tool => tool.toolKey === action) && path[3] === "connect" && method === "POST") {
      if (!state.connectedTools.includes(action)) state.connectedTools.push(action);
      return Response.json({ status: "connected" });
    }
  }
  return error("This action is outside the prepared BrightPath rehearsal.", 404);
}

/** Read after the lazy import completes. Mutations and the write happen in one JS turn. */
export function respondToRehearsal(input: string, init?: RequestInit): Response {
  const path = new URL(input, window.location.origin).pathname;
  if (!path.startsWith("/api/")) return error("Unknown rehearsal request.", 404);
  const stateKey = isBakehouseRehearsal() ? "oriant-bakehouse-v1" : REHEARSAL_STATE;
  const raw = sessionStorage.getItem(stateKey);
  const state: Rehearsal = raw ? JSON.parse(raw) : initialRehearsal();
  const body = typeof init?.body === "string" ? JSON.parse(init.body) as Body : {};
  const response = route(state, path.slice(5).split("/"), init?.method ?? "GET", body);
  if (response.ok) sessionStorage.setItem(stateKey, JSON.stringify(state));
  return response;
}
