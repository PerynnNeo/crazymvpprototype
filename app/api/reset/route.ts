import { NextResponse } from "next/server";
import { statePayload } from "@/lib/server/api";
import { resetDb } from "@/lib/server/store";
import { LiveDraftError, requireSameOrigin } from "@/lib/server/live-discovery-store";
import { assertSupabaseConfigured } from "@/lib/server/supabase";

export const dynamic = "force-dynamic";

/** Start over from a clean session (demo rehearsal — blueprint §25.2). */
export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
  } catch (error) {
    if (error instanceof LiveDraftError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
  assertSupabaseConfigured();
  const db = await resetDb();
  return NextResponse.json(statePayload(db));
}
