import { createHmac } from "node:crypto";
import { LiveDraftError, requireSameOrigin } from "./live-discovery-store";
import { getSupabaseAdmin } from "./supabase";

/** The SDP offer is the sole browser-provided transport parameter sent to OpenAI. */
export async function readLiveOffer(request: Request): Promise<Record<string, unknown> & { sdp: string }> {
  requireSameOrigin(request);
  if (!process.env.OPENAI_API_KEY) throw new LiveDraftError(503, "Live calling needs the server’s OpenAI project key. You can still type your answers.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new LiveDraftError(415, "A JSON connection offer is required.");
  const limit = 65_536;
  if (Number(request.headers.get("content-length")) > limit) throw new LiveDraftError(413, "This connection offer is too large.");
  const reader = request.body?.getReader();
  if (!reader) throw new LiveDraftError(400, "A connection offer is required.");
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); throw new LiveDraftError(413, "This connection offer is too large."); }
    parts.push(value);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { /* reject malformed offers below */ }
  const sdp = input?.sdp;
  if (typeof sdp !== "string" || !/^v=0\r?\n/.test(sdp) || !/^m=audio /m.test(sdp) || !/^m=application /m.test(sdp)) {
    throw new LiveDraftError(400, "An audio and data connection offer is required.");
  }
  return input;
}

/** The same hourly network budget applies to company discovery and agent design. */
export async function reserveAddressSlot(request: Request, organizationId: string, sessionId: string | null, kind: VoiceUsage = "live"): Promise<void> {
  const db = getSupabaseAdmin();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!db || !key) throw new LiveDraftError(503, "Live call storage is unavailable.");
  const ip = process.env.VERCEL === "1"
    ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || "unknown" : "local";
  const hour = Math.floor(Date.now() / 3_600_000);
  const digest = createHmac("sha256", key).update(`${hour}:${ip}`).digest("hex").slice(0, 32);
  const prefix = `${kind}-ip:${digest}:`;
  const { data, error } = await db.from("system_events").select("external_id").like("external_id", prefix + "%");
  if (error) throw new LiveDraftError(503, "Live call storage is unavailable.");
  const used = new Set((data ?? []).map(row => row.external_id));
  for (let slot = 0; slot < allowance[kind].hour; slot++) {
    const externalId = prefix + slot;
    if (used.has(externalId)) continue;
    const claimed = await db.from("system_events").insert({
      external_id: externalId, organization_id: organizationId, session_id: sessionId,
      scope: "voice", event: kind === "live" ? "live_session_request" : "guided_voice_request", status: "completed", created_at: new Date().toISOString(),
    });
    if (!claimed.error) return;
    if (claimed.error.code !== "23505") throw new LiveDraftError(503, "Live call storage is unavailable.");
  }
  throw new LiveDraftError(429, "This network has reached its hourly live call limit. Try again later or continue typing.");
}

type VoiceUsage = "live" | "guided";
// A guided interview makes a request for each question and recorded answer.
const allowance = { live: { hour: 20, minute: 4 }, guided: { hour: 120, minute: 16 } };
const localBudget = globalThis as typeof globalThis & { oriantPresentationStarts?: number[]; oriantGuidedVoiceStarts?: number[] };
/** A presentation stores no business records. Hosted workers share the normal durable quota. */
export async function reservePresentationCall(request: Request, kind: VoiceUsage = "live") {
  const loopback = ["127.0.0.1", "localhost", "[::1]"];
  const publicOrigin = request.headers.get("origin") ?? request.url;
  if (process.env.VERCEL !== "1" && loopback.includes(new URL(request.url).hostname) && loopback.includes(new URL(publicOrigin).hostname)) {
    const now = Date.now();
    const key = kind === "live" ? "oriantPresentationStarts" : "oriantGuidedVoiceStarts";
    const starts = (localBudget[key] ?? []).filter(at => now - at < 3_600_000);
    if (starts.length >= allowance[kind].hour || starts.filter(at => now - at < 60_000).length >= allowance[kind].minute) {
      throw new LiveDraftError(429, "The local call limit has been reached. Try again later or continue typing.");
    }
    localBudget[key] = [...starts, now];
    return;
  }
  const db = getSupabaseAdmin();
  if (!db) throw new LiveDraftError(503, "Live call storage is unavailable.");
  // system_events requires an organization FK. Keep presentation usage separate
  // from both the presenter's own organization and the company's saved sessions.
  const id = "e810fba1-ccbb-428d-b11a-1f5fd6839990";
  const result = await db.from("organizations").upsert({
    id, external_key: "oriant:presentation-call-usage", name: "Oriant presentations",
  }, { onConflict: "id", ignoreDuplicates: true });
  if (result.error) throw new LiveDraftError(503, "Live call storage is unavailable.");
  await reserveAddressSlot(request, id, null, kind);
}

export async function exchangeLiveOffer(sdp: string, session: object): Promise<string> {
  const response = await fetch("https://api.openai.com/v1/live/sessions", {
    method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ session, transport: { type: "webrtc", sdp } }),
    signal: AbortSignal.timeout(20_000), cache: "no-store",
  });
  if (!response.ok) {
    const message = response.status === 429 ? "OpenAI has reached a billing or capacity limit. Try again later or continue typing."
      : [401, 403, 404].includes(response.status) ? "Check the server’s OpenAI project key and GPT Live model access."
      : "OpenAI could not start the call. Try again or continue typing.";
    throw new LiveDraftError(response.status === 429 ? 429 : 502, message);
  }
  const data = await response.json();
  if (typeof data.transport?.sdp !== "string" || !data.transport.sdp) throw new LiveDraftError(502, "OpenAI returned an incomplete connection answer.");
  return data.transport.sdp;
}
