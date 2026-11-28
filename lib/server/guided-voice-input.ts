import { LiveDraftError, requireSameOrigin } from "./live-discovery-store";

/** Check the actual body size as well as any advertised length. */
export async function guidedVoiceBody(request: Request, type: string, limit: number) {
  requireSameOrigin(request);
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.split(";")[0].toLowerCase() !== type) throw new LiveDraftError(415, "Unexpected request format.");
  if (Number(request.headers.get("content-length")) > limit) throw new LiveDraftError(413, "This response is too large.");
  const reader = request.body?.getReader();
  if (!reader) throw new LiveDraftError(400, "A response is required.");
  const parts: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      throw new LiveDraftError(413, "This response is too large.");
    }
    parts.push(value);
  }
  return new Response(Buffer.concat(parts), { headers: { "content-type": contentType } });
}

export function guidedVoiceError(error: unknown) {
  const status = error instanceof LiveDraftError ? error.status : 500;
  const message = error instanceof LiveDraftError ? error.message : "The voice service is unavailable.";
  return Response.json({ ok: false, question: null, error: message }, { status });
}
