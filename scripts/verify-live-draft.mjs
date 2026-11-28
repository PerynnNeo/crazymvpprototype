// Run with node scripts/verify-live-draft.mjs. The real routes and Supabase
// client run against an in-memory PostgREST transport. No credentials or network.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundle = await build({
  absWorkingDir: root,
  stdin: {
    resolveDir: root,
    contents: `
      export { GET, POST, PATCH } from "./app/api/onboarding/live/draft/route";
      export { claimVoiceStart, withLiveDraftAction } from "./lib/server/live-discovery-store";
    `,
  },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const module = { exports: {} };
new Function("module", "require", bundle.outputFiles[0].text)(module, createRequire(import.meta.url));
const { GET, POST, PATCH, claimVoiceStart, withLiveDraftAction } = module.exports;

const origin = "https://oriant.example";
const url = origin + "/api/onboarding/live/draft";
const tables = { organizations: [], onboarding_sessions: [], onboarding_answers: [] };
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
let holdConcurrentWrites;
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const target = new URL(request.url);
  assert.equal(target.origin, "https://supabase.invalid");
  const rows = tables[target.pathname.split("/").at(-1)];
  assert.ok(rows, "unexpected table: " + target.pathname);
  if (request.method === "POST") {
    const data = await request.json();
    const keys = target.searchParams.get("on_conflict").split(",");
    const found = rows.some(row => keys.every(key => row[key] === data[key]));
    if (!found) rows.push(data);
    return new Response(null, { status: 201 });
  }
  const filters = [...target.searchParams].filter(([key]) => key !== "select");
  const matches = row => filters.every(([key, term]) => {
    assert.ok(term.startsWith("eq."), "unsupported test predicate: " + term);
    const value = key === "value->>etag" ? row.value.etag : row[key];
    return value === term.slice(3);
  });
  if (request.method === "GET") return Response.json(rows.filter(matches));
  assert.equal(request.method, "PATCH");
  const data = await request.json();
  if (holdConcurrentWrites) await holdConcurrentWrites();
  const updated = rows.filter(matches);
  for (const row of updated) Object.assign(row, data);
  return Response.json(updated);
};

function request(cookie = "", method = "GET", data, source = origin) {
  return new Request(url, {
    method, headers: { cookie, origin: source, "content-type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
}

async function startGuest() {
  const response = await POST(request("", "POST"));
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  return cookie.split(";")[0];
}

const load = async cookie => (await GET(request(cookie))).json();
const edit = (cookie, baseRevision, operationId, changes, callToken) =>
  PATCH(request(cookie, "PATCH", { baseRevision, operationId, changes, callToken }));

assert.equal((await load("")).draft.revision, 0);
assert.equal(tables.organizations.length, 0, "opening the landing page should not allocate a guest");
assert.equal((await POST(request("", "POST", undefined, "https://elsewhere.example"))).status, 403);
const a = await startGuest();
const b = await startGuest();
assert.notEqual(a, b);

const business = { company_name: "Lantern Bicycle Repair" };
assert.equal((await edit(a, 0, "business", business)).status, 200);
assert.equal((await load(b)).draft.fields.company_name, "");
assert.equal((await load(a)).draft.fields.company_name, business.company_name);
assert.ok(!JSON.stringify(tables).includes(business.company_name), "draft facts were stored in clear text");
assert.ok(!JSON.stringify(tables).includes(a.split("=")[1]), "guest bearer secret leaked into storage");
assert.equal((await (await edit(a, 0, "business", business)).json()).draft.revision, 1);
assert.equal((await edit(a, 0, "business", { company_name: "different" })).status, 409);
assert.equal((await edit(a, 1, "bad", { arbitrary_table: "not a field" })).status, 400);

const firstCall = await claimVoiceStart(request(a));
const secondCall = await claimVoiceStart(request(a));
assert.notEqual(firstCall.callToken, secondCall.callToken);
assert.equal((await edit(a, 1, "superseded", { human_decisions: "old" }, firstCall.callToken)).status, 410);

// Both workers read the same snapshot before either conditional update runs.
let arrivals = 0;
let release;
const ready = new Promise(resolve => { release = resolve; });
holdConcurrentWrites = async () => {
  if (++arrivals === 2) { holdConcurrentWrites = null; release(); }
  await ready;
};
const competing = await Promise.all([
  edit(a, 1, "caller", { human_decisions: "Coordinator" }, secondCall.callToken),
  edit(a, 1, "editor", { human_decisions: "Owner" }),
]);
assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
assert.equal((await competing.find(response => response.status === 409).json()).draft.revision, 2);
assert.equal((await edit(a, 2, "correction", { human_decisions: "Duty manager" })).status, 200);
assert.equal((await load(a)).draft.fields.human_decisions, "Duty manager");

const action = (name, run) => withLiveDraftAction(request(a), 3, name, run);
await assert.rejects(action("approve", async () => {}), error => error.status === 409);
await action("prepare", async owned => {
  assert.equal(owned.draft.fields.human_decisions, "Duty manager");
  assert.equal((await edit(a, 3, "during-prepare", { human_decisions: "too late" })).status, 409);
});
await assert.rejects(action("approve", async () => { throw Error("handoff write failed"); }), /handoff write failed/);
assert.equal((await edit(a, 3, "during-retry", { human_decisions: "too late" })).status, 409);
await action("approve", async () => {});
assert.equal((await load(a)).approvedRevision, 3);
assert.equal((await load(b)).approvedRevision, null);
assert.equal((await edit(a, 3, "after-approve", { human_decisions: "too late" })).status, 409);
console.log("Passed draft isolation, encrypted storage, concurrent edits, retries, superseded calls and approval.");
