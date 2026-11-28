// Exercise the actual route handlers with a deterministic PostgREST and SDP transport.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = "./app/api/planner/agent/[agentConfigId]/design-call";
const { outputFiles } = await build({ absWorkingDir: root, stdin: { resolveDir: root, contents: `
  export { POST as live } from "${dir}/live/route";
  export { POST as turn } from "${dir}/turn/route";
  export { POST as start } from "${dir}/start/route";
  export { POST as clarify } from "${dir}/clarify/route";
  export { POST as configure } from "./app/api/planner/agent/[agentConfigId]/configure/route";
  export { loadDb } from "./lib/server/store";
  export { initializeLiveDraft, withLiveDraftAction } from "./lib/server/live-discovery-store";
  export { requireSameOrigin } from "./lib/server/live-discovery-store";
` }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
const compiled = { exports: {} };
new Function("module", "require", outputFiles[0].text)(compiled, createRequire(import.meta.url));
const { live, turn, start, clarify, configure, loadDb, initializeLiveDraft, withLiveDraftAction, requireSameOrigin } = compiled.exports;
const origin = "http://localhost:3000";
const ingress = source => new Request(origin, { headers: { host: "127.0.0.1:3000", origin: source, "sec-fetch-site": "same-origin" } });
assert.doesNotThrow(() => requireSameOrigin(ingress("http://127.0.0.1:3000")));
assert.throws(() => requireSameOrigin(ingress("https://other.invalid")), err => err.status === 403);
const offer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
process.env.OPENAI_API_KEY = "server-side-test-key";
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
process.env.VERCEL = "";
const provider = [];
const tables = Object.fromEntries(["organizations", "onboarding_sessions", "onboarding_answers", "company_reports", "role_b_handoffs",
  "workforce_plans", "agent_configs", "agent_design_sessions", "agent_design_turns", "system_events"].map(table => [table, []]));
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.origin === "https://api.openai.com") {
    assert.equal(url.pathname, "/v1/live/sessions");
    assert.equal(req.headers.get("authorization"), "Bearer server-side-test-key");
    provider.push(await req.json());
    return Response.json({ transport: { sdp: "server-answer" }, projectSecret: "never-forward" });
  }
  assert.equal(url.origin, "https://db.invalid", "Unexpected network destination");
  const rows = tables[url.pathname.split("/").at(-1)];
  assert.ok(rows, "Unexpected table: " + url.pathname);
  if (req.method === "POST") {
    const row = await req.json();
    const keys = (url.searchParams.get("on_conflict") ?? "id").split(",");
    const existing = rows.some(r => keys.every(k => row[k] !== undefined && r[k] === row[k]));
    if (!existing) rows.push(row);
    return Response.json(existing ? [] : [row], { status: 201 });
  }
  const filters = [...url.searchParams].filter(([key]) => !["order", "limit", "select"].includes(key));
  let selected = rows.filter(row => filters.every(([key, term]) => {
    const value = key.split(/->>?/).reduce((obj, k) => obj?.[k], row);
    if (term === "is.null") return value == null;
    if (term.startsWith("like.")) return String(value).startsWith(term.slice(5, -1));
    assert.ok(term.startsWith("eq."), "Unknown predicate: " + term);
    return String(value) === term.slice(3);
  }));
  const order = url.searchParams.get("order")?.split(".");
  if (order) selected.sort((a, b) => String(a[order[0]]).localeCompare(String(b[order[0]])) * (order[1] === "desc" ? -1 : 1));
  if (url.searchParams.has("limit")) selected = selected.slice(0, Number(url.searchParams.get("limit")));
  if (req.method === "PATCH") {
    const patch = await req.json();
    selected.forEach(row => Object.assign(row, patch));
  } else assert.equal(req.method, "GET");
  return Response.json(selected);
};
const request = (data, cookie = "", source = origin) => new Request(origin + "/api/design", {
  method: "POST", headers: { origin: source, cookie, "content-type": "application/json" }, body: JSON.stringify(data),
});
const agentId = randomUUID(), sessionId = randomUUID(), company = await initializeLiveDraft(request({}));
const cookie = company.cookie.split(";")[0];
const props = id => ({ params: Promise.resolve({ agentConfigId: id }) });
const planId = randomUUID(), handoffId = randomUUID();
const q = { id: "forbidden", question: "Who approves?", reason: "", helperText: "", examples: [] };
tables.agent_configs.push({ id: agentId, agent_type: "custom", agent_key: "intake", workforce_plan_id: planId, status: "needs_information", config: {
  designInterview: { sessionId, questions: [q], round: 1, revision: randomUUID() },
} });
tables.agent_design_sessions.push({ id: sessionId, status: "in_progress", agent_config_id: agentId });
tables.workforce_plans.push({ id: planId, organization_id: company.owned.organizationId, role_b_handoff_id: handoffId,
  status: "draft", plan: { agents: [{ agentKey: "intake", name: "Intake", reasoning: "Coordinate intake decisions" }] } });
tables.role_b_handoffs.push({ id: handoffId, session_id: company.owned.sessionId });
tables.company_reports.push({ session_id: company.owned.sessionId, status: "approved", report: { exec: "An intake workflow", constraints: ["Owner reviews each offer"] } });
const payload = { sdp: offer, sessionId };
assert.equal((await live(request(payload, "", "https://other.invalid"), props(agentId))).status, 403);
assert.equal((await live(request(payload), props(agentId))).status, 404);
assert.equal((await live(request(payload, cookie), props(agentId))).status, 404);
for (const action of ["prepare", "approve"]) await withLiveDraftAction(request({}, cookie), 0, action, async () => {});
const other = await initializeLiveDraft(request({}));
assert.equal((await live(request(payload, other.cookie.split(";")[0]), props(agentId))).status, 404);
assert.equal((await live(request({ ...payload, sessionId: randomUUID() }, cookie), props(agentId))).status, 404);
assert.equal(provider.length, 0);
const opened = await live(request(payload, cookie), props(agentId));
assert.equal(opened.status, 201); assert.deepEqual(await opened.json(), { sdp: "server-answer" });
assert.equal(provider[0].transport.sdp, offer);
assert.equal(provider[0].session.model, "gpt-live-1.1");
assert.equal(provider[0].session.store, false);
assert.match(JSON.stringify(provider[0].session.input), /Owner reviews each offer/);
const tool = provider[0].session.delegation.responses.tools[0];
assert.equal(tool.name, "confirm_design_answer");
assert.deepEqual(tool.parameters.properties.questionId.enum, ["forbidden"]);
const reply = (answer, previousAnswer) => turn(request({ sessionId, questionId: q.id, answer, previousAnswer, source: "voice" }, cookie), props(agentId));
assert.equal((await reply("Pat")).status, 200);
assert.equal((await reply("Maya", "Pat")).status, 200);
assert.equal((await reply("Maya", "Pat")).status, 200);
assert.equal((await reply("Joe", "Pat")).status, 409);
for (const unrelated of ["", other.cookie.split(";")[0], cookie + "; oriant-live-plan=" + other.owned.sessionId]) {
  assert.equal((await start(request({}, unrelated), props(agentId))).status, 404);
  assert.equal((await turn(request({ sessionId, questionId: q.id, answer: "Someone else", previousAnswer: "Maya" }, unrelated), props(agentId))).status, 404);
  assert.equal((await clarify(request({ sessionId }, unrelated), props(agentId))).status, 404);
}
assert.equal((await (await start(request({}, cookie), props(agentId))).json()).answers.forbidden, "Maya");
const spec = (await (await clarify(request({ sessionId }, cookie), props(agentId))).json()).agent.config.spec;
assert.equal(spec.forbidden, "Maya");
assert.equal((await configure(request({ spec }, other.cookie.split(";")[0]), props(agentId))).status, 404);
assert.equal((await configure(request({ spec }, cookie), props(agentId))).status, 200);
assert.equal((await clarify(request({ sessionId }, other.cookie.split(";")[0]), props(agentId))).status, 404);
assert.equal((await live(request(payload, cookie), props(agentId))).status, 404);

// The original guided onboarding selects the latest session belonging to
// its workspace; it has no private discovery cookie. Exercise the persisted
// plan and interview with another organization's newer data also present.
const { org } = await loadDb();
const guidedOrg = randomUUID(), guidedSession = randomUUID(), guidedAgent = randomUUID(), guidedCall = randomUUID();
const guidedPlan = randomUUID(), guidedHandoff = randomUUID();
tables.organizations.push({ id: guidedOrg, external_key: `mock:${org.name}:${org.owner}`.toLowerCase(), name: org.name });
tables.onboarding_sessions.push(
  { id: randomUUID(), external_id: "old-guided-session", organization_id: guidedOrg, updated_at: "2026-11-26" },
  { id: guidedSession, external_id: "current-guided-session", organization_id: guidedOrg, updated_at: "2026-11-27" },
  { id: randomUUID(), external_id: "another-organization", organization_id: randomUUID(), updated_at: "2026-11-28" },
);
tables.role_b_handoffs.push({ id: guidedHandoff, session_id: guidedSession });
tables.company_reports.push({ session_id: guidedSession, status: "approved", report: { exec: "Guided operations", constraints: ["The desk owner reviews exceptions."] } });
tables.workforce_plans.push({ id: guidedPlan, organization_id: guidedOrg, role_b_handoff_id: guidedHandoff, status: "draft", plan: {} });
tables.agent_configs.push({ id: guidedAgent, agent_type: "custom", agent_key: "coordinator", workforce_plan_id: guidedPlan,
  status: "needs_information", config: { designInterview: { sessionId: guidedCall, questions: [q], round: 1, revision: randomUUID() } } });
tables.agent_design_sessions.push({ id: guidedCall, status: "in_progress", agent_config_id: guidedAgent });
const guidedOffer = { sdp: offer, sessionId: guidedCall };
assert.equal((await live(request(guidedOffer, cookie + "; oriant-live-plan=" + company.owned.sessionId), props(guidedAgent))).status, 404);
assert.equal((await live(request(guidedOffer), props(guidedAgent))).status, 201);
assert.match(JSON.stringify(provider.at(-1).session.input), /The desk owner reviews exceptions/);
assert.equal((await turn(request({ sessionId: guidedCall, questionId: q.id, answer: "The desk owner" }), props(guidedAgent))).status, 200);
assert.equal((await (await start(request({}), props(guidedAgent))).json()).answers.forbidden, "The desk owner");
tables.workforce_plans.at(-1).role_b_handoff_id = null;
assert.equal((await (await start(request({}), props(guidedAgent))).json()).answers.forbidden, "The desk owner");
assert.equal((await live(request(guidedOffer), props(guidedAgent))).status, 404);
const presetId = randomUUID();
tables.agent_configs.push({ id: presetId, status: "needs_configuration", agent_type: "preset", config: {} });
assert.equal((await configure(request({ tone: "Friendly" }), props(presetId))).status, 200);

const bakery = randomUUID() + "-rush-order-coordinator";
const presentation = { sdp: offer, sessionId: "design-" + bakery, presentation: { answers: { objective: "Answer by 7 AM." } } };
const before = tables.system_events.length;
assert.equal((await live(request(presentation), props(bakery))).status, 201);
assert.equal(tables.system_events.length, before);
assert.match(JSON.stringify(provider.at(-1).session.input), /Sunrise Bakehouse/);
assert.match(JSON.stringify(provider.at(-1).session.input), /Answer by 7 AM/);
assert.equal((await live(request({ ...presentation, presentation: { answers: { arbitrary: "override" } } }), props(bakery))).status, 404);
assert.equal((await live(request({ ...presentation, sdp: "v=0" }), props(bakery))).status, 400);
assert.equal((await live(request({ ...presentation, sdp: offer + "x".repeat(66000) }), props(bakery))).status, 413);
const harborline = randomUUID() + "-contractor-invoice-reviewer";
const harborlineOffer = { sdp: offer, sessionId: "design-" + harborline,
  presentation: { answers: {objective: "Gather the invoice and the signed work ticket."}, companyRule: "Leah approves queries. Finance releases payments." } };
assert.equal((await live(request(harborlineOffer), props(harborline))).status, 201);
const harborlineContext = JSON.stringify(provider.at(-1).session.input);
assert.match(harborlineContext, /Harborline Property Management/);
assert.match(harborlineContext, /can’t find the ticket/);
assert.match(harborlineContext, /Finance releases payments/);
assert.doesNotMatch(harborlineContext, /Bakehouse|BrightPath/);
for (let i=0; i<2; i++) assert.equal((await live(request(presentation), props(bakery))).status, 201);
assert.equal((await live(request(presentation), props(bakery))).status, 429);
console.log("Verified authenticated agent Live negotiation, scoped tool schema, owner corrections, approved-report lock, and rate-limited presentation calls.");
