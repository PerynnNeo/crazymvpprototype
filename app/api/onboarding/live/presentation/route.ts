import { NextResponse } from "next/server";
import { emptyLiveDraft, LIVE_FIELDS } from "@/lib/live-discovery";
import { discoveryLiveConfiguration } from "@/lib/server/discovery-live-configuration";
import { exchangeLiveOffer, readLiveOffer, reservePresentationCall } from "@/lib/server/gpt-live";
import { LiveDraftError } from "@/lib/server/live-discovery-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The walkthrough keeps its notes in the presenting tab and opens a real, rate-limited audio session. */
export async function POST(request: Request) {
  try {
    const { sdp, draft: input } = await readLiveOffer(request);
    const draft = emptyLiveDraft();
    if (input && typeof input === "object" && "fields" in input && input.fields && typeof input.fields === "object") {
      const fields = input.fields as Record<string, unknown>;
      for (const key of LIVE_FIELDS) {
        const value = fields[key];
        if (typeof value === "string") draft.fields[key] = value.slice(0, key === "workflow_steps" ? 8000 : 2400);
      }
    }
    await reservePresentationCall(request);
    const answer = await exchangeLiveOffer(sdp, discoveryLiveConfiguration(draft, "presentation"));
    return NextResponse.json({ sdp: answer, callToken: crypto.randomUUID() }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const known = error instanceof LiveDraftError;
    return NextResponse.json({ error: known ? error.message : "The voice service could not open this call. Try again or type your answers." },
      { status: known ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}
