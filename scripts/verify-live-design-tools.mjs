import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const bundle = await build({ absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
  entryPoints: ["components/mock/agents/agentDesignTool.ts"], bundle: true, platform: "node", format: "esm", write: false });
const { agentDesignTool } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
let session = { sessionId: "one-design", questions: [{ id: "reserve", question: "How many boxes should stay for walk-ins?" },
  { id: "split", question: "Who can approve a split?" }], answers: {} };
const writes = [], events = [];
let unavailable = false;
const tool = agentDesignTool(session, {
  send: event => events.push(event), warn() {}, publish: value => { session = value; },
  save: async (...args) => { if (unavailable) throw Error("No response"); writes.push(args); },
});
const begin = id => tool.receive({ type: "session.delegation.created", delegation: { id } });
const nested = (id, event) => tool.receive({ type: "response.event", delegation_id: id, event });
const item = (id, call_id, questionId, answer, name = "confirm_design_answer") => nested(id, {
  type: "response.output_item.done", item: { type: "function_call", name, call_id, arguments: JSON.stringify({ questionId, answer }) },
});
const done = async id => { nested(id, { type: "response.completed" }); await tool.drain(); };
const result = id => JSON.parse(events.find(event => event.item?.call_id === id).item.output);

begin("opening");
item("opening", "premature", "split", "Maya");
item("opening", "unknown", "activate", "approve", "approve_workforce");
item("opening", "reserve10", "reserve", "Hold ten boxes for walk-ins.");
await done("opening");
assert.equal(result("premature").status, "awaiting_answer");
assert.equal(result("unknown").status, "unsaved");
assert.deepEqual(result("reserve10").nextQuestion, session.questions[1]);
assert.equal(events.filter(event => event.type === "response.create").length, 1);

begin("older"); begin("correction");
item("correction", "reserve20", "reserve", "Actually, hold twenty for walk-ins.");
await done("correction");
item("older", "late", "reserve", "Hold ten.");
await done("older");
assert.equal(result("late").status, "newer_answer_kept");
assert.deepEqual(writes.at(-1), ["reserve", "Actually, hold twenty for walk-ins.", "Hold ten boxes for walk-ins."]);

unavailable = true;
begin("failure"); item("failure", "lost", "split", "Maya approves."); await done("failure");
assert.equal(result("lost").status, "unsaved");
assert.equal(session.answers.split, undefined);
unavailable = false;
begin("final");
let drained = false;
const leaving = tool.finishPending().then(() => { drained = true; });
await Promise.resolve();
assert.equal(drained, false);
item("final", "split", "split", "Maya approves.");
await done("final"); await leaving;
assert.equal(result("split").nextQuestion, null);
assert.deepEqual(session.answers, { reserve: "Actually, hold twenty for walk-ins.", split: "Maya approves." });
item("final", "split", "split", "Maya approves."); await done("final");
assert.equal(writes.length, 3);
console.log("Verified agent turn order, in-call correction, delayed delegation, failed save, duplicate output and approval boundary.");
