/**
 * Workforce plan proposal generation for the Person B planner backend.
 *
 * Independent of lib/server/planner.ts (the existing orchestrator-adjacent
 * planner) and lib/server/orchestrator.ts — nothing here imports either.
 * Uses the aiandJson adapter from lib/server/providers/aiand.ts, which
 * already implements the {mode, data, error} live/fixture convention; this
 * module just consumes that honestly rather than re-implementing it.
 */
import { aiandJson } from "../providers/aiand";
import { PlannerError } from "./errors";
import type { AgentTemplate } from "./types";
import type { CompanyReport } from "../../contracts";

export interface AgentProposal {
  templateKeyOrNull: string | null;
  agentKey: string;
  name: string;
  reasoning: string;
  requiredTools: string[];
}

interface AgentPlanResponse {
  agents: AgentProposal[];
}

/**
 * Strict JSON schema for the AI& call. Wrapped in a top-level object
 * (`{agents: [...]}`) rather than a bare array — OpenAI-compatible strict
 * json_schema mode requires an object at the root. Unwrapped immediately
 * after parsing. Every object level uses additionalProperties:false with
 * every property in `required`, matching the convention already used by
 * lib/server/discovery.ts's REPORT_SCHEMA.
 */
const AGENT_PLAN_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["agents"],
  properties: {
    agents: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["templateKeyOrNull", "agentKey", "name", "reasoning", "requiredTools"],
        properties: {
          templateKeyOrNull: { type: ["string", "null"] },
          agentKey: { type: "string" },
          name: { type: "string" },
          reasoning: { type: "string" },
          requiredTools: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};

function isAgentProposal(value: unknown): value is AgentProposal {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    (v.templateKeyOrNull === null || typeof v.templateKeyOrNull === "string") &&
    typeof v.agentKey === "string" &&
    v.agentKey.length > 0 &&
    typeof v.name === "string" &&
    v.name.length > 0 &&
    typeof v.reasoning === "string" &&
    Array.isArray(v.requiredTools) &&
    v.requiredTools.every((t) => typeof t === "string")
  );
}

/** Validates structure AND cross-references templateKeyOrNull against real template keys. */
function validateAgentPlanResponse(
  data: unknown,
  templateKeys: Set<string>
): AgentProposal[] | null {
  if (!data || typeof data !== "object") return null;
  const agents = (data as Record<string, unknown>).agents;
  if (!Array.isArray(agents) || agents.length === 0) return null;
  if (!agents.every(isAgentProposal)) return null;
  const proposals = agents as AgentProposal[];
  if (proposals.some((p) => p.templateKeyOrNull !== null && !templateKeys.has(p.templateKeyOrNull))) {
    return null;
  }
  return proposals;
}

function dedupeAgentKeys(proposals: AgentProposal[]): AgentProposal[] {
  const reserved = new Set(proposals.map(proposal => proposal.agentKey));
  const used = new Set<string>();
  return proposals.map(proposal => {
    let key = proposal.agentKey;
    if (used.has(key)) {
      let suffix = 2;
      do {
        key = `${proposal.agentKey}_${suffix++}`;
      } while (reserved.has(key) || used.has(key));
    }
    used.add(key);
    return key === proposal.agentKey ? proposal : { ...proposal, agentKey: key };
  });
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "agent"
  );
}

function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(word =>
    word.length > 3 ? word.replace(/(?<!s)s$/, "") : word);
}

function taskHasTerm(task: Set<string>, term: string): boolean {
  if (task.has(term)) return true;
  // Catalog roles such as "screener" and "scheduler" appear as verbs in a brief.
  return term.length > 4 && term.endsWith("er") &&
    (task.has(term.slice(0, -2)) || task.has(term.slice(0, -1)));
}

/** Choose a preset only when the owner describes its task and names the tools it needs. */
function matchTemplate(work: string, tools: Set<string>, templates: AgentTemplate[]) {
  const task = new Set(words(work));
  const matches = templates.filter(template => {
    const name = words(template.name).filter(word => !["a", "an", "the", "agent", "assistant"].includes(word));
    return name.length > 0 && name.every(word => taskHasTerm(task, word)) &&
      (name.length > 1 || work.toLowerCase().includes(template.name.toLowerCase())) &&
      (template.required_tools ?? []).every(tool => tools.has(tool.toLowerCase()));
  });
  return matches.length === 1 ? matches[0] : null;
}

function buildFixtureProposals(
  report: CompanyReport,
  toolIds: string[],
  templates: AgentTemplate[]
): AgentProposal[] {
  const statedTools = [...new Set(toolIds.map(tool => tool.trim()).filter(Boolean))];
  const toolSet = new Set(statedTools.map(tool => tool.toLowerCase()));
  const namedCases = report.useCases.filter(useCase => useCase.name.trim());
  const processes = report.processes.filter(process => process.name.trim());
  const work: Array<{ name: string; trigger: string }> = namedCases.length ? namedCases : processes;
  if (!work.length) {
    const workflow = report.facts.find(fact => fact.k.toLowerCase() === "workflow")?.v.trim();
    work.push({ name: workflow || "Workflow to clarify", trigger: "" });
  }
  const approval = report.constraints.map(rule => rule.trim()).filter(Boolean).join(" ");

  return work.map(({ name, trigger }) => {
    const template = matchTemplate(name, toolSet, templates);
    const reasoning = [
      template ? `The ${template.name} template supports this task.` : "This workflow needs a custom design based on your team's steps.",
      trigger && trigger.toLowerCase() !== "to confirm" ? `Your team described the trigger as “${trigger}”.` : "",
      approval ? `Your team keeps this decision with a person. ${approval}` : "",
    ].filter(Boolean).join(" ");
    return {
      templateKeyOrNull: template?.key ?? null,
      agentKey: slugify(name),
      name,
      reasoning,
      requiredTools: template?.required_tools ?? statedTools,
    };
  });
}

export async function proposeAgentPlan(input: {
  report: CompanyReport;
  toolIds: string[];
  templates: AgentTemplate[];
}): Promise<AgentProposal[]> {
  const templateKeys = new Set(input.templates.map((t) => t.key));
  const fixture: AgentPlanResponse = { agents: buildFixtureProposals(input.report, input.toolIds, input.templates) };

  const templateSummary = input.templates
    .map((t) => `- ${t.key} (${t.category}): requires ${(t.required_tools ?? []).join(", ") || "no tools"}`)
    .join("\n");

  const system = [
    "You design a workforce plan for an AI operations platform.",
    "Given a company's use cases, processes, pain points, approval rules, and tools in use,",
    "propose one agent per use case. If an existing agent template is a good",
    "match (by category and required-tools overlap with the reported tool",
    "list), propose that template by its exact key. Otherwise propose a",
    "custom agent with templateKeyOrNull set to null.",
    "Only use template keys from the provided list — never invent one.",
    "Respect human-only decisions and limit proposals to the owner's stated automation scope. A tool mentioned during discovery still needs a connection and permission.",
  ].join(" ");

  const user = [
    `Executive summary: ${input.report.exec}`,
    `Facts: ${input.report.facts.map((f) => `${f.k}: ${f.v}`).join("; ")}`,
    `Processes: ${input.report.processes.map((p) => `${p.name} (trigger: ${p.trigger}, systems: ${p.systems})`).join("; ")}`,
    `Pain points: ${input.report.pain.map((p) => `${p.t}: ${p.detail}`).join("; ")}`,
    `Use cases: ${input.report.useCases.map((u) => `${u.name} (trigger: ${u.trigger}, risk: ${u.risk})`).join("; ")}`,
    `Human approval rules: ${input.report.constraints.join("; ") || "to confirm"}`,
    `Tools in use: ${input.toolIds.join(", ") || "none"}`,
    "Available templates:",
    templateSummary,
  ].join("\n");

  const call = () =>
    aiandJson<AgentPlanResponse>({
      operation: "workforce_plan_generation",
      system,
      user,
      schemaName: "agent_plan_proposals",
      schema: AGENT_PLAN_SCHEMA,
      fixture,
    });

  const first = await call();
  let validated = validateAgentPlanResponse(first.data, templateKeys);

  if (!validated) {
    if (first.mode === "live") {
      const retry = await call();
      validated = validateAgentPlanResponse(retry.data, templateKeys);
    }
    if (!validated) {
      throw new PlannerError(502, "AI& returned an invalid plan proposal after retry.");
    }
  }

  return dedupeAgentKeys(validated);
}
