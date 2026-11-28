// Run with node scripts/verify-open-discovery-plan.mjs. Uses the production report,
// handoff and planner functions entirely in memory, with live providers disabled.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: { resolveDir: root, contents: `
    export { emptyLiveDraft } from "./lib/live-discovery";
    export { prepareLiveReport, liveDiscoveryHandoff } from "./lib/server/live-discovery-report";
    export { getCanonicalToolIds } from "./lib/server/planner/db";
    export { proposeAgentPlan } from "./lib/server/planner/generate";
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
process.env.AIAND_API_KEY = "";
let requests = 0;
globalThis.fetch = () => {
  requests++;
  throw new Error("Unexpected network request in offline planning");
};
const compiled = { exports: {} };
new Function("module", "require", outputFiles[0].text)(compiled, createRequire(import.meta.url));
const { emptyLiveDraft, prepareLiveReport, liveDiscoveryHandoff, getCanonicalToolIds, proposeAgentPlan } = compiled.exports;

const resumeScreener = {
  key: "hr_resume_screener", name: "Resume Screener", category: "HR",
  description: "Screens and scores incoming resumes against role criteria, flagging top candidates for review.",
  required_tools: ["gmail", "google-drive"],
};
const studio = {
  company_name: "Copper Glaze Studio",
  repetitive_task: "Prepare the kiln loading schedule",
  workflow_steps: "Read firing temperatures on job cards. Group compatible ceramics for the next kiln load.",
  human_decisions: "Only the head potter may approve a firing.",
};

async function discoveryPlan(fields) {
  const draft = emptyLiveDraft();
  Object.assign(draft.fields, fields);
  draft.revision = 1;
  const report = await prepareLiveReport(draft);
  const approved = {
    ...report, status: "approved", approvedBy: "Discovery owner", approvedAt: "2026-11-01T12:00:00Z",
  };
  const handoff = liveDiscoveryHandoff(draft, "5c419e6e-9afb-459c-8497-69789b2d2232", approved);
  const toolIds = getCanonicalToolIds(handoff);
  const proposals = await proposeAgentPlan({ report: approved, toolIds, templates: [resumeScreener] });
  assert.equal(requests, 0);
  assert.ok(proposals.length > 0);
  return { handoff, report, proposals, toolIds };
}

test("a ceramics workflow keeps the owner's tools and approval boundary without acquiring an unrelated HR template", async () => {
  const { report, handoff, proposals, toolIds } = await discoveryPlan({
    ...studio,
    selected_tools: "Gmail\nGoogle Drive\nStudio kiln log",
    proposed_work: "Draft a kiln loading schedule grouped by firing temperature.",
  });
  assert.equal(handoff.structured_findings.business_context.company_name, studio.company_name);
  assert.deepEqual(report.constraints, [studio.human_decisions]);
  assert.deepEqual(handoff.structured_findings.workflow_summary.human_only_decisions, [studio.human_decisions]);
  assert.deepEqual(toolIds, ["gmail", "google-drive", "Studio kiln log"]);
  const kilnWorkflow = proposals.find(agent => /kiln/i.test(agent.name));
  assert.ok(kilnWorkflow);
  assert.deepEqual(kilnWorkflow.requiredTools, toolIds);
  assert.ok(kilnWorkflow.reasoning.includes(studio.human_decisions));
  const matchedTemplates = proposals.map(agent => agent.templateKeyOrNull).filter(key => key !== null);
  assert.deepEqual(matchedTemplates, []);
});

test("a minimal approvable brief still produces a proposal for the named workflow", async () => {
  const { proposals } = await discoveryPlan(studio);
  assert.ok(proposals.some(agent => /kiln/i.test(agent.name)), `Expected a kiln workflow, got: ${proposals.map(agent => agent.name)}`);
});

test("a recruiting workflow can use the catalog's matching resume screener", async () => {
  const { proposals } = await discoveryPlan({
    company_name: "Fairstage Theatre",
    repetitive_task: "Screen incoming resumes for backstage roles",
    workflow_steps: "Collect resumes in Gmail. Compare each application with the hiring criteria in Drive.",
    selected_tools: "Gmail\nGoogle Drive",
    proposed_work: "Screen and score incoming resumes against role criteria.",
    human_decisions: "The producer decides who receives an interview.",
  });
  assert.ok(proposals.some(agent => agent.templateKeyOrNull === resumeScreener.key));
});
