import { NextResponse } from "next/server";
import { exchangeLiveOffer, readLiveOffer, reserveAddressSlot, reservePresentationCall } from "@/lib/server/gpt-live";
import { LiveDraftError } from "@/lib/server/live-discovery-store";
import { designLiveConfiguration, ownedDesignContext, presentationDesignContext } from "@/lib/server/planner/design-live";
import { PlannerError } from "@/lib/server/planner/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ agentConfigId: string }> }) {
  const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
  try {
    const offer = await readLiveOffer(request);
    const { agentConfigId } = await params;
    let context;
    if (offer.presentation !== undefined) {
      context = presentationDesignContext(agentConfigId, offer.sessionId, offer.presentation);
      await reservePresentationCall(request);
    } else {
      const owned = await ownedDesignContext(request, agentConfigId, offer.sessionId);
      context = owned.context;
      await reserveAddressSlot(request, owned.organizationId, owned.companySessionId);
    }
    const sdp = await exchangeLiveOffer(offer.sdp, designLiveConfiguration(context));
    return NextResponse.json({ sdp }, { status: 201, headers });
  } catch (error) {
    if (error instanceof LiveDraftError || error instanceof PlannerError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    return NextResponse.json({ error: "The design call could not connect. Try again or continue with your saved questions." }, { status: 503, headers });
  }
}
