import { isHarborlineRehearsal, rehearsalStateKey } from "./brightpath-client";
import { HARBORLINE_AGENT_KEY, isInvoicePolicy } from "./harborline";
import { atLeast } from "../mock/state-machine";
import { useDemoStore } from "../mock/store";

export const HARBORLINE_RUNTIME_EVENT = "oriant-harborline-runtime-updated";
export const HARBORLINE_JOURNAL = "oriant-harborline-runtime-v1";
type Action = { path: string; method: "POST"; body: Record<string, unknown> };
type SavedPlan = {
  sessionId: string;
  planApprovedAt: string | null;
  connectedTools: string[];
  agents: { agent_key: string; config: { invoicePolicy?: unknown } }[];
};

export function harborlineRuntimeRequested() {
  return isHarborlineRehearsal() || (typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("demo") === "harborline");
}

function savedPlan(): SavedPlan | null {
  if (!isHarborlineRehearsal()) return null;
  return JSON.parse(sessionStorage.getItem(rehearsalStateKey()) || "null");
}

export function harborlineConnectionsReady() {
  const plan = savedPlan();
  return !!plan?.planApprovedAt && ["gmail", "google-drive"].every(key => plan.connectedTools?.includes(key));
}

export function harborlineApproval() {
  const plan = savedPlan();
  const policy = plan?.agents.find(agent => agent.agent_key === HARBORLINE_AGENT_KEY)?.config.invoicePolicy;
  if (!plan?.planApprovedAt || !isInvoicePolicy(policy)) return null;
  return { approvedAt: plan.planApprovedAt, missingTicket: policy.missingTicket, sessionId: plan.sessionId };
}

function locked(message: string) {
  return Response.json({ error: message }, { status: 409 });
}

// Each write receives the preceding commit's journal, including when two controls
// are used in quick succession. Reads started after a write wait for its result.
let pendingWrite = Promise.resolve();

export function runtimeFetch(path: string, init?: RequestInit): Promise<Response> {
  if (!harborlineRuntimeRequested()) return fetch(path, init);
  const method = init?.method?.toUpperCase() ?? "GET";
  const sessionId = savedPlan()?.sessionId;
  const execute = async () => {
    init?.signal?.throwIfAborted();
    const approval = harborlineApproval();
    if (!approval || approval.sessionId !== sessionId || !harborlineConnectionsReady()) {
      return locked("Approve the workforce plan and connect its tools to open this workforce.");
    }
    const stored = JSON.parse(sessionStorage.getItem(HARBORLINE_JOURNAL) || "null");
    const journal: Action[] = stored?.sessionId === sessionId && stored?.approvedAt === approval.approvedAt ? stored.journal : [];
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const request = { path, method, body };
    const response = await fetch("/api/demo/harborline/runtime", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: init?.signal, cache: "no-store",
      body: JSON.stringify({ approvedAt: approval.approvedAt, missingTicket: approval.missingTicket, journal, request }),
    });
    if (!response.ok || method !== "POST") return response;
    const endpoint = path.split("?")[0];
    const suite = endpoint === "/api/runtime/sandbox" && !body.scenarioId && body.stress !== false;
    const persists = suite || ["/api/runtime/build", "/api/runtime/activation", "/api/runtime/agents", "/api/runtime/approvals"].includes(endpoint);
    if (!persists) return response;
    const result = await response.clone().json();
    if (savedPlan()?.sessionId !== sessionId) return locked("This workforce session has ended.");
    journal.push({ path, method: "POST", body });
    sessionStorage.setItem(HARBORLINE_JOURNAL, JSON.stringify({ sessionId, approvedAt: approval.approvedAt, journal }));
    const phase = endpoint === "/api/runtime/build" && result.ready ? "sandbox_ready" :
      suite && result.ready ? "ready_to_activate" :
      endpoint === "/api/runtime/activation" && result.deployment ? "active_workspace" : null;
    const store = useDemoStore.getState();
    if (phase && !atLeast(store.journey, phase)) store.setJourney(phase);
    window.dispatchEvent(new Event(HARBORLINE_RUNTIME_EVENT));
    return response;
  };
  const result = pendingWrite.then(execute);
  if (method === "POST") pendingWrite = result.then(() => {}, () => {});
  return result;
}
