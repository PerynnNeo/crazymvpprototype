import { readOwnedLiveDraft } from "../live-discovery-store";
import { resolveSessionRecord } from "../onboarding-supabase";
import { loadDb } from "../store";
import { getOnboardingSession, getRoleBHandoffById, workforcePlans } from "./db";
import { PlannerError } from "./errors";

const unavailable = () => new PlannerError(404, "Reopen the agent from your workforce plan to continue its design.");

/** Resolve the same active company as the planner before reading or changing a private agent interview. */
export async function requireDesignOwner(request: Request, workforcePlanId: string) {
  const plan = await workforcePlans.get(workforcePlanId);
  if (!plan) throw unavailable();
  const handoff = plan.role_b_handoff_id && await getRoleBHandoffById(plan.role_b_handoff_id);
  const session = handoff ? await getOnboardingSession(handoff.session_id) : null;
  if (session && session.organization_id !== plan.organization_id) throw unavailable();
  const selected = request.headers.get("cookie")?.match(/(?:^|;\s*)oriant-live-plan=([^;]*)/)?.[1];
  if (selected || session?.external_id?.startsWith("live:")) {
    const owner = await readOwnedLiveDraft(request);
    if (!session || !owner || owner.sessionId !== session.id || owner.organizationId !== plan.organization_id ||
        (selected && selected !== session.id) || owner.approvedRevision !== owner.draft.revision) throw unavailable();
  } else {
    // Guided intake selects the most recently updated session for its server
    // workspace. Only identity is needed here, not the full onboarding snapshot.
    const current = await resolveSessionRecord(await loadDb(), { latest: true });
    if (!current || current.orgId !== plan.organization_id || current.externalId.startsWith("live:") ||
        (handoff && current.sessionId !== handoff.session_id)) throw unavailable();
  }
  // Older guided plans can predate a usable handoff. They can continue their
  // existing interview in their own workspace; voice needs the linked report.
  return { plan, companySessionId: session?.id ?? null };
}
