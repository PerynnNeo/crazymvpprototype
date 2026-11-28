import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { withPlannerErrors } from "@/lib/server/planner/http";
import { PlannerError } from "@/lib/server/planner/errors";
import { agentConfigs } from "@/lib/server/planner/db";
import { awaitsDesign, readInterviewCheckpoint } from "@/lib/server/planner/design-call";
import { requireDesignOwner } from "@/lib/server/planner/design-owner";
import { isDeepStrictEqual } from "node:util";

/** Personalize a proposed agent: merges arbitrary config fields, marks it configured. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ agentConfigId: string }> }
) {
  return withPlannerErrors(async () => {
    const { agentConfigId } = await params;
    const patch = (await req.json()) as Record<string, unknown>;

    const agent = await agentConfigs.get(agentConfigId);
    if (!agent) throw new PlannerError(404, "Agent config not found.");
    if (agent.archived_at) throw new PlannerError(404, "This agent has been removed from the plan.");
    if (agent.agent_type === "custom") await requireDesignOwner(req, agent.workforce_plan_id);
    // A response can be lost after a successful approval. Replaying the same
    // report is safe, while a second tab cannot overwrite the approved text.
    const matchesApproval = (row: typeof agent) => row.status === "configured" && row.agent_type === "custom"
      && Object.keys(patch).length === 1 && patch.spec && isDeepStrictEqual(row.config?.spec, patch.spec);
    if (matchesApproval(agent)) return NextResponse.json({ agent });
    if (awaitsDesign(agent)) {
      throw new PlannerError(400, `Agent "${agent.agent_key}" needs its design interview before configuration.`);
    }

    if (agent.status !== "needs_configuration") {
      throw new PlannerError(
        400,
        `Agent "${agent.agent_key}" is not awaiting configuration (current status: ${agent.status}).`
      );
    }

    const mergedConfig = { ...(agent.config ?? {}), ...patch };
    const changes = { config: mergedConfig, status: "configured" };
    let updated;
    if (agent.agent_type !== "custom") {
      updated = await agentConfigs.update(agentConfigId, changes);
    } else {
      if (awaitsDesign({ ...agent, config: mergedConfig })) throw new PlannerError(400, "A design report is required.");
      updated = await agentConfigs.updateDesign(agent, readInterviewCheckpoint(agent.config)?.revision, changes);
      if (!updated) {
        const latest = await agentConfigs.get(agentConfigId);
        if (latest && matchesApproval(latest)) return NextResponse.json({ agent: latest });
        throw new PlannerError(409, "The agent design changed. Reopen the agent to review it.");
      }
    }

    return NextResponse.json({ agent: updated });
  });
}
