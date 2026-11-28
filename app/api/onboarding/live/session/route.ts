import { NextResponse } from "next/server";
import { discoveryLiveConfiguration } from "@/lib/server/discovery-live-configuration";
import { claimVoiceStart, LiveDraftError } from "@/lib/server/live-discovery-store";
import { readLiveOffer, reserveAddressSlot, exchangeLiveOffer } from "@/lib/server/gpt-live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    const { sdp } = await readLiveOffer(request);
    const owned = await claimVoiceStart(request);
    await reserveAddressSlot(request, owned.organizationId, owned.sessionId);
    const answer = await exchangeLiveOffer(sdp, discoveryLiveConfiguration(owned.draft));
    return NextResponse.json({ sdp: answer, callToken: owned.callToken }, { status: 201, headers });
  } catch (error) {
    if (error instanceof LiveDraftError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    return NextResponse.json({ error: "Live calling is temporarily unavailable. You can continue with your draft." }, { status: 503, headers });
  }
}
