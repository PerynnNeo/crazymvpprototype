import { NextResponse } from "next/server";
import type { CompanyReport } from "@/lib/contracts";
import { LiveDraftError, readOwnedLiveDraft, requireSameOrigin, withLiveDraftAction } from "@/lib/server/live-discovery-store";
import { liveDiscoveryHandoff, prepareLiveReport } from "@/lib/server/live-discovery-report";
import { saveDiscoveryHandoff } from "@/lib/server/onboarding-supabase";
import { getSupabaseAdmin } from "@/lib/server/supabase";

export const dynamic = "force-dynamic";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function failure(error: unknown) {
  if (error instanceof LiveDraftError) return json({ error: error.message }, error.status);
  return json({ error: "Could not load or save the report. Please try again." }, 503);
}

function rememberPlannerSession(response: NextResponse, request: Request, sessionId: string) {
  response.cookies.set("oriant-live-plan", sessionId, {
    httpOnly: true, secure: new URL(request.url).protocol === "https:", sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30,
  });
}

async function getReport(sessionId: string, revision: number) {
  const { data, error } = await getSupabaseAdmin()!.from("company_reports").select("report")
    .eq("session_id", sessionId).eq("version", revision).maybeSingle();
  if (error) throw error;
  return (data?.report ?? null) as CompanyReport | null;
}

async function saveReport(sessionId: string, report: CompanyReport) {
  const { error } = await getSupabaseAdmin()!.from("company_reports").upsert({
    session_id: sessionId, version: report.version, status: report.status, report,
    approved_by: report.approvedBy ?? null, approved_at: report.approvedAt ?? null, updated_at: new Date().toISOString(),
  }, { onConflict: "session_id,version" });
  if (error) throw error;
}

export async function GET(request: Request) {
  try {
    const owned = await readOwnedLiveDraft(request);
    const revision = owned?.draft.revision ?? 0;
    const report = owned && owned.preparedRevision === revision ? await getReport(owned.sessionId, revision) : null;
    // A previous approval may have written the report but still need to retry
    // its planner handoff. Only expose success after both writes commit.
    const approved = owned && owned.approvedRevision === revision && report?.status === "approved";
    const visibleReport = report?.status === "approved" && !approved
      ? { ...report, status: "draft", approvedAt: undefined, approvedBy: undefined } : report;
    const response = json({ report: visibleReport, revision, sessionId: owned?.sessionId ?? null });
    if (approved) rememberPlannerSession(response, request, owned.sessionId);
    return response;
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const body = await request.json().catch(() => null);
    const action = body?.action;
    const revision = body?.revision;
    if ((action !== "prepare" && action !== "approve") || !Number.isSafeInteger(revision) || revision < 1) {
      return json({ error: "Choose a saved brief revision to review." }, 400);
    }
    const result = await withLiveDraftAction(request, revision, action, async owned => {
      let report = await getReport(owned.sessionId, revision);
      if (action === "prepare" && !report) {
        report = await prepareLiveReport(owned.draft);
        await saveReport(owned.sessionId, report);
      }
      if (!report) throw new LiveDraftError(409, "Prepare and review this brief before approving it.");
      if (action === "approve" && owned.approvedRevision !== revision) {
        const db = getSupabaseAdmin()!;
        if (report.status !== "approved") {
          report = { ...report, status: "approved", approvedBy: "Discovery owner", approvedAt: new Date().toISOString() };
          await saveReport(owned.sessionId, report);
        }
        const org = await db.from("organizations").update({ name: owned.draft.fields.company_name })
          .eq("id", owned.organizationId);
        if (org.error) throw org.error;
        await saveDiscoveryHandoff(owned.sessionId, `live-discovery:${owned.sessionId}`, revision,
          liveDiscoveryHandoff(owned.draft, owned.sessionId, report));
      }
      return { report, sessionId: owned.sessionId, revision };
    });
    const response = json(result);
    if (action === "approve") rememberPlannerSession(response, request, result.sessionId);
    return response;
  } catch (error) { return failure(error); }
}
