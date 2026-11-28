import * as build from "@/app/api/runtime/build/route";
import * as sandbox from "@/app/api/runtime/sandbox/route";
import * as activation from "@/app/api/runtime/activation/route";
import * as runs from "@/app/api/runtime/run/route";
import * as agents from "@/app/api/runtime/agents/route";
import * as approvals from "@/app/api/runtime/approvals/route";
import * as scheduler from "@/app/api/runtime/scheduler/route";
import * as notifications from "@/app/api/runtime/notifications/route";
import * as calendar from "@/app/api/runtime/calendar/route";
import * as integrations from "@/app/api/runtime/integrations/route";
import { HARBORLINE_AGENT_KEY } from "@/lib/demo/harborline";
import { harborlinePlan, harborlineReasoner, harborlineScenarios } from "@/lib/demo/harborline-plan";
import { withPresentationRuntime, type RuntimeSession } from "@/lib/runtime/session";
import { FixedClock } from "@/lib/runtime/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Action {
  path: string;
  method: "GET" | "POST";
  body?: Record<string, unknown>;
}

type Handler = (request: Request) => Promise<Response>;
const reads: Record<string, Handler> = {
  build: build.GET, sandbox: sandbox.GET, activation: activation.GET, run: runs.GET, agents: agents.GET,
  approvals: approvals.GET, scheduler: scheduler.GET, notifications: notifications.GET, calendar: calendar.GET, integrations: integrations.GET,
};
const writes: Record<string, Handler> = {
  build: build.POST, sandbox: sandbox.POST, activation: activation.POST, agents: agents.POST, approvals: approvals.POST,
};
const error = (message: string, status: number) => Response.json({ error: message }, { status });
const maxJournalActions = 96;
const maxBytes = 32_768;

async function readBoundedBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > maxBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

function parseAction(value: unknown): Action | null {
  if (!value || typeof value !== "object") return null;
  const { path, method, body } = value as Partial<Action>;
  if (typeof path !== "string" || !/^\/api\/runtime\/[a-z]+(?:\?[^#]*)?$/.test(path) || path.length > 1600) return null;
  if (method !== "GET" && method !== "POST") return null;
  if (body !== undefined && body !== null && (typeof body !== "object" || Array.isArray(body))) return null;
  return { path, method, body: body ?? undefined };
}

function resource(action: Action) {
  return action.path.slice("/api/runtime/".length).split("?")[0];
}

function recorded(action: Action) {
  if (action.method !== "POST") return false;
  const area = resource(action);
  if (area === "sandbox") return !action.body?.scenarioId && action.body?.stress !== false;
  return ["build", "activation", "agents", "approvals"].includes(area);
}

/** Handlers are called in-process. The URL only supplies the native handler with query parameters. */
function nativeRequest(action: Action) {
  return new Request(`http://harborline.invalid${action.path}`, { method: action.method,
    headers: { "Content-Type": "application/json" },
    body: action.method === "POST" ? JSON.stringify(action.body ?? {}) : undefined });
}

async function execute(action: Action, session: RuntimeSession, checked: { suite: boolean }, replay = false): Promise<Response> {
  const area = resource(action);
  const table = action.method === "GET" ? reads : writes;
  if (!Object.hasOwn(table, area)) return error("This control is unavailable in the Harborline workspace.", 404);
  if (action.method === "POST") {
    if (area === "agents" && !["pause", "resume"].includes(String(action.body?.action))) return error("Choose pause or resume.", 400);
    if (area === "activation" && !checked.suite) return error("Run the full Sandbox suite before deployment.", 409);
    if (session.executor.clock instanceof FixedClock) session.executor.clock.advance(500);
  }
  // The saved plan and packages are identical for every repeated full suite
  // in this session. A replay needs its gate, while a new test needs its trace.
  if (replay && area === "sandbox" && checked.suite && recorded(action)) return new Response(null, { status: 204 });
  const response = await table[area](nativeRequest(action));
  if (!response.ok || action.method !== "POST") return response;
  if (area === "sandbox" && !action.body?.scenarioId) {
    const result = await response.clone().json();
    checked.suite = result.ready === true || result.verdict?.ready === true;
  }
  if (area === "activation" && (await response.clone().json()).outcome === "activated") {
    // Run the newly deployed packages against the Friday batch. The decisions,
    // metrics, audit log and approval all come from the normal executor.
    const work = [
      { agentId: "invoice-intake", payload: { invoiceCase: "friday" }, expected: "completed" },
      { agentId: HARBORLINE_AGENT_KEY, payload: { invoiceCase: "credited" }, expected: "completed" },
      { agentId: HARBORLINE_AGENT_KEY, payload: { invoiceCase: "friday" }, expected: "awaiting_approval" },
    ];
    for (const { agentId, payload, expected } of work) {
      if (session.executor.clock instanceof FixedClock) session.executor.clock.advance(1000);
      const run = await runs.POST(nativeRequest({ path: "/api/runtime/run", method: "POST", body: { agentId, payload } }));
      if (!run.ok || (await run.json()).status !== expected) return error("The Friday invoice batch could not complete its first review.", 422);
    }
  }
  return response;
}

export async function POST(request: Request) {
  const text = await readBoundedBody(request);
  if (text === null) return error("The Harborline session is too large.", 413);
  let raw: { approvedAt?: unknown; missingTicket?: unknown; journal?: unknown; request?: unknown };
  try { raw = JSON.parse(text); } catch { return error("A Harborline session is required.", 400); }
  if (!raw || typeof raw !== "object" || typeof raw.approvedAt !== "string" || !Number.isFinite(Date.parse(raw.approvedAt)) ||
      !/^\d{4}-\d{2}-\d{2}T/.test(raw.approvedAt) || !Array.isArray(raw.journal) || raw.journal.length > maxJournalActions ||
      (raw.missingTicket !== "ask_site_manager" && raw.missingTicket !== "ask_leah")) return error("Approve the Harborline plan before opening its workforce.", 400);
  const action = parseAction(raw.request);
  const journal = raw.journal.map(parseAction);
  if (!action || journal.some(entry => !entry || !recorded(entry))) return error("Invalid Harborline action.", 400);
  // Keep a full session readable. Decline a new mutation before it could be
  // stored locally and make every subsequent read too large to restore.
  if (recorded(action)) {
    const savedBytes = new TextEncoder().encode(JSON.stringify(raw.journal)).length;
    const actionBytes = new TextEncoder().encode(JSON.stringify(action)).length;
    if (journal.length >= maxJournalActions || savedBytes + actionBytes > maxBytes - 4096) {
      return error("This rehearsal has reached its change history limit. Its workspace remains available to review.", 409);
    }
  }
  const plan = harborlinePlan(raw.missingTicket, raw.approvedAt);
  return withPresentationRuntime({ plan, reasoner: harborlineReasoner(raw.missingTicket), scenarios: harborlineScenarios(raw.missingTicket) },
    async session => {
      const checked = { suite: false };
      for (const entry of journal) {
        const replay = await execute(entry!, session, checked, true);
        if (!replay.ok) return error(`The Harborline session could not restore its ${resource(entry!)} step.`, 409);
      }
      return execute(action, session, checked);
    });
}
