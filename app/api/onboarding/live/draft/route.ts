import { NextResponse } from "next/server";
import { emptyLiveDraft } from "@/lib/live-discovery";
import {
  initializeLiveDraft, LiveDraftError, parseLiveDraftPatch, readOwnedLiveDraft, requireSameOrigin,
  updateLiveDraft, type OwnedLiveDraft,
} from "@/lib/server/live-discovery-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function snapshot(record?: OwnedLiveDraft | null) {
  return {
    draft: record?.draft ?? emptyLiveDraft(),
    preparedRevision: record?.preparedRevision ?? null,
    approvedRevision: record?.approvedRevision ?? null,
  };
}

function respond(body: object, status = 200, cookie?: string | null) {
  const response = NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });
  if (cookie) response.headers.set("Set-Cookie", cookie);
  return response;
}

function failure(error: unknown) {
  if (error instanceof LiveDraftError) {
    return respond({ error: error.message, ...(error.current ? snapshot(error.current) : {}) }, error.status);
  }
  return respond({ error: "Discovery storage could not complete the request. Please retry." }, 503);
}

export async function GET(request: Request) {
  try { return respond(snapshot(await readOwnedLiveDraft(request))); }
  catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const result = await initializeLiveDraft(request);
    return respond(snapshot(result.owned), 200, result.cookie);
  } catch (error) { return failure(error); }
}

async function readPatch(request: Request) {
  const max = 128 * 1024;
  if (Number(request.headers.get("content-length")) > max) throw new LiveDraftError(413, "That draft update is too large.");
  const reader = request.body?.getReader();
  if (!reader) throw new LiveDraftError(400, "Provide a draft update.");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.length;
    if (bytes > max) {
      await reader.cancel();
      throw new LiveDraftError(413, "That draft update is too large.");
    }
    chunks.push(part.value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch { throw new LiveDraftError(400, "Provide a valid JSON draft update."); }
}

export async function PATCH(request: Request) {
  try {
    requireSameOrigin(request);
    const patch = parseLiveDraftPatch(await readPatch(request));
    return respond(snapshot(await updateLiveDraft(request, patch)));
  } catch (error) { return failure(error); }
}
