import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { COMPANY_SETUP_FIELDS, emptyLiveDraft, LIVE_FIELDS, WORKFLOW_FIELDS, type LiveDraft, type LiveField } from "../live-discovery";
import { getSupabaseAdmin } from "./supabase";

const COOKIE_NAME = "oriant_discovery_guest";
const QUESTION_ID = "live_discovery_draft_v1";
const REPORT_LEASE_MS = 2 * 60_000;
const FIELD_LIMIT = 2400;

export interface OwnedLiveDraft {
  draft: LiveDraft;
  organizationId: string;
  sessionId: string;
  preparedRevision: number | null;
  approvedRevision: number | null;
}

type Document = Pick<OwnedLiveDraft, "draft" | "preparedRevision" | "approvedRevision"> & {
  recent: Array<{ id: string; digest: string }>;
  voiceStarts: number[];
  callToken: string | null;
  approvalPending: boolean;
  lease: { id: string; expires: number } | null;
};

type StoredRecord = { token: string; organizationId: string; sessionId: string; etag: string; doc: Document };
type Envelope = { etag: string; iv: string; ciphertext: string; tag: string };

export class LiveDraftError extends Error {
  constructor(public readonly status: number, message: string, public readonly current?: OwnedLiveDraft) {
    super(message);
  }
}

export function requireSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (origin === new URL(request.url).origin) return;
  if (request.headers.get("sec-fetch-site") === "same-origin") {
    if (!origin) return;
    // Next can construct request.url from its server bind hostname. Behind a
    // proxy or on loopback that can differ from the browser's real origin.
    try {
      const browser = new URL(origin);
      if (browser.origin === origin && browser.host === request.headers.get("host") &&
          ["http:", "https:"].includes(browser.protocol)) return;
    } catch { /* Invalid or opaque origin. */ }
  }
  throw new LiveDraftError(403, "Open Oriant to make changes to your discovery session.");
}

function database() {
  const client = getSupabaseAdmin();
  if (!client) throw new LiveDraftError(503, "Discovery storage is not configured.");
  return client;
}

function checkDatabase(error: { message: string } | null) {
  if (error) throw new LiveDraftError(503, "Discovery storage is unavailable. Try again in a moment.");
}

function guestToken(request: Request) {
  const match = request.headers.get("cookie")?.match(/(?:^|;\s*)oriant_discovery_guest=([0-9a-f]{64})(?:;|$)/);
  return match?.[1] ?? null;
}

export function liveGuestCookie(token: string, request: Request) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`;
}

/** Derived identifiers keep partial initialization retryable without putting the bearer secret in business tables. */
function guestId(token: string, purpose: "organization" | "session") {
  const bytes = createHash("sha256").update(purpose).update(Buffer.from(token, "hex")).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const id = bytes.toString("hex");
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

/** Existing answer tables also serve the demo. Keep private, pre-approval drafts opaque to those readers. */
function seal(token: string, doc: Document): Envelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(token, "hex"), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(doc), "utf8"), cipher.final()]);
  return { etag: randomUUID(), iv: iv.toString("base64"), ciphertext: ciphertext.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

function unseal(token: string, value: Envelope): Document {
  try {
    const cipher = createDecipheriv("aes-256-gcm", Buffer.from(token, "hex"), Buffer.from(value.iv, "base64"));
    cipher.setAuthTag(Buffer.from(value.tag, "base64"));
    const bytes = Buffer.concat([cipher.update(Buffer.from(value.ciphertext, "base64")), cipher.final()]);
    const doc = JSON.parse(bytes.toString("utf8")) as Document;
    doc.draft = emptyLiveDraft(doc.draft);
    return doc;
  } catch {
    throw new LiveDraftError(503, "Oriant could not open your saved discovery draft.");
  }
}

function owned(record: StoredRecord): OwnedLiveDraft {
  const { draft, preparedRevision, approvedRevision } = record.doc;
  return { draft, preparedRevision, approvedRevision, sessionId: record.sessionId, organizationId: record.organizationId };
}

async function readRecord(token: string): Promise<StoredRecord | null> {
  const sessionId = guestId(token, "session");
  const organizationId = guestId(token, "organization");
  const row = await database().from("onboarding_answers").select("value")
    .eq("session_id", sessionId).eq("question_id", QUESTION_ID).maybeSingle();
  checkDatabase(row.error);
  if (!row.data) return null;
  const value = row.data.value as Envelope;
  return { token, sessionId, organizationId, etag: value.etag, doc: unseal(token, value) };
}

export async function readOwnedLiveDraft(request: Request): Promise<OwnedLiveDraft | null> {
  const token = guestToken(request);
  if (!token) return null;
  const record = await readRecord(token);
  return record ? owned(record) : null;
}

export async function initializeLiveDraft(request: Request) {
  const cookie = guestToken(request);
  const token = cookie ?? randomBytes(32).toString("hex");
  const existing = cookie ? await readRecord(token) : null;
  if (existing) return { owned: owned(existing), cookie: null };

  const organizationId = guestId(token, "organization");
  const sessionId = guestId(token, "session");
  const now = new Date().toISOString();
  const client = database();
  // Separate guest rows also give the existing planner real, caller-scoped foreign keys.
  const org = await client.from("organizations").upsert({
    id: organizationId, external_key: `live:${organizationId}`, name: "Discovery workspace",
  }, { onConflict: "id", ignoreDuplicates: true });
  checkDatabase(org.error);
  const session = await client.from("onboarding_sessions").upsert({
    id: sessionId, external_id: `live:${sessionId}`, organization_id: organizationId,
    schema_version: "live-discovery-v1", preferred_channel: "typed", status: "in_progress",
    current_step: "intro", created_at: now, updated_at: now,
  }, { onConflict: "id", ignoreDuplicates: true });
  checkDatabase(session.error);
  const doc: Document = {
    draft: emptyLiveDraft(), recent: [], voiceStarts: [], callToken: null, approvalPending: false,
    preparedRevision: null, approvedRevision: null, lease: null,
  };
  const answer = await client.from("onboarding_answers").upsert({
    session_id: sessionId, question_id: QUESTION_ID, field_path: "discovery.draft",
    value: seal(token, doc), source: "live_discovery", confirmed: false, updated_at: now,
  }, { onConflict: "session_id,question_id", ignoreDuplicates: true });
  checkDatabase(answer.error);
  const record = await readRecord(token);
  if (!record) throw new LiveDraftError(503, "Could not open the new discovery draft.");
  return { owned: owned(record), cookie: cookie ? null : liveGuestCookie(token, request) };
}

/** Compare-and-swap both content and metadata so concurrent guests, tabs and workers cannot lose changes. */
async function modify(request: Request, change: (record: StoredRecord) => boolean): Promise<OwnedLiveDraft> {
  const token = guestToken(request);
  if (!token) throw new LiveDraftError(401, "Open a discovery draft first.");
  for (let retry = 0; retry < 5; retry++) {
    const record = await readRecord(token);
    if (!record) throw new LiveDraftError(404, "Could not find your discovery draft.");
    if (!change(record)) return owned(record);
    const result = await database().from("onboarding_answers")
      .update({ value: seal(token, record.doc), updated_at: new Date().toISOString() })
      .eq("session_id", record.sessionId).eq("question_id", QUESTION_ID)
      .eq("value->>etag", record.etag).select("session_id").maybeSingle();
    checkDatabase(result.error);
    if (result.data) return owned(record);
  }
  const current = await readOwnedLiveDraft(request);
  throw new LiveDraftError(409, "Your draft changed. Review the latest version and retry.", current ?? undefined);
}

export interface LiveDraftPatch {
  baseRevision: number;
  operationId: string;
  changes: Partial<Record<LiveField, string>>;
  callToken?: string;
}

export function parseLiveDraftPatch(value: unknown): LiveDraftPatch {
  if (!value || typeof value !== "object") throw new LiveDraftError(400, "Provide a discovery update.");
  const { baseRevision, operationId, changes, callToken } = value as Record<string, unknown>;
  if (typeof baseRevision !== "number" || !Number.isSafeInteger(baseRevision) || baseRevision < 0) {
    throw new LiveDraftError(400, "Provide the current draft revision.");
  }
  if (typeof operationId !== "string" || !/^[A-Za-z0-9_.:-]{1,160}$/.test(operationId)) {
    throw new LiveDraftError(400, "Provide a valid operation ID.");
  }
  if (callToken !== undefined && (typeof callToken !== "string" || callToken.length !== 36)) {
    throw new LiveDraftError(400, "Invalid voice session.");
  }
  if (!changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length) {
    throw new LiveDraftError(400, "Include at least one discovery field.");
  }
  const fields: LiveDraftPatch["changes"] = {};
  for (const [field, content] of Object.entries(changes)) {
    if (!LIVE_FIELDS.includes(field as LiveField) || typeof content !== "string") {
      throw new LiveDraftError(400, "Unrecognized discovery field or value.");
    }
    if (content.length > (field === "workflow_steps" ? 8000 : FIELD_LIMIT)) {
      throw new LiveDraftError(400, "One of the discovery fields is too long.");
    }
    fields[field as LiveField] = content.trim();
  }
  return { baseRevision, operationId, changes: fields, callToken };
}

export async function updateLiveDraft(request: Request, patch: LiveDraftPatch) {
  const digest = createHash("sha256").update(JSON.stringify([
    // Preserve operation receipts already issued before setup fields were added.
    patch.baseRevision, ...WORKFLOW_FIELDS.map(field => patch.changes[field] ?? null),
    ...COMPANY_SETUP_FIELDS.filter(field => patch.changes[field] !== undefined).map(field => [field, patch.changes[field]]),
  ])).digest("hex");
  return modify(request, (record) => {
    const { doc } = record;
    if (patch.callToken !== undefined && doc.callToken !== patch.callToken) {
      throw new LiveDraftError(410, "A newer call has taken over this draft.");
    }
    const receipt = doc.recent.find(entry => entry.id === patch.operationId);
    if (receipt) {
      if (receipt.digest !== digest) throw new LiveDraftError(409, "That edit ID was already used.", owned(record));
      return false;
    }
    if (doc.approvedRevision !== null) throw new LiveDraftError(409, "Your report is already approved.", owned(record));
    if (doc.approvalPending) throw new LiveDraftError(409, "Please retry approval to finish saving this report.", owned(record));
    if (doc.lease && doc.lease.expires > Date.now()) {
      throw new LiveDraftError(409, "Your report is being saved. Try this edit again in a moment.", owned(record));
    }
    if (doc.draft.revision !== patch.baseRevision) {
      throw new LiveDraftError(409, "Your draft changed. Review the latest version and retry.", owned(record));
    }
    doc.draft = { revision: doc.draft.revision + 1, fields: { ...doc.draft.fields, ...patch.changes } };
    doc.recent = [...doc.recent.slice(-63), { id: patch.operationId, digest }];
    doc.preparedRevision = null;
    doc.lease = null;
    return true;
  });
}

export async function claimVoiceStart(request: Request) {
  const callToken = randomUUID();
  const state = await modify(request, record => {
    const { doc } = record;
    if (doc.approvedRevision !== null || doc.approvalPending) throw new LiveDraftError(409, "This discovery is in report approval.", owned(record));
    const now = Date.now();
    const recent = doc.voiceStarts.filter(start => start > now - 3_600_000);
    if (recent.length >= 20 || recent.filter(start => start > now - 60_000).length >= 4) {
      throw new LiveDraftError(429, "Too many call attempts. Please try again later.");
    }
    doc.voiceStarts = [...recent, now];
    doc.callToken = callToken;
    return true;
  });
  return { ...state, callToken };
}

/** The caller writes its canonical report/handoff idempotently for this exact revision. */
export async function withLiveDraftAction<T>(
  request: Request,
  revision: number,
  action: "prepare" | "approve",
  run: (record: OwnedLiveDraft) => Promise<T>,
): Promise<T> {
  const id = randomUUID();
  const state = await modify(request, record => {
    const { doc } = record;
    if (doc.draft.revision !== revision) throw new LiveDraftError(409, "Review the current draft first.", owned(record));
    if (doc.lease && doc.lease.expires > Date.now()) throw new LiveDraftError(409, "Another report action is in progress.", owned(record));
    if (action === "prepare" && (doc.approvedRevision !== null || doc.approvalPending)) {
      throw new LiveDraftError(409, "This report is in approval.", owned(record));
    }
    if (action === "approve" && doc.preparedRevision !== revision) throw new LiveDraftError(409, "Prepare and review this revision first.", owned(record));
    doc.lease = { id, expires: Date.now() + REPORT_LEASE_MS };
    // An approval can write its report before the handoff fails. Keep this
    // revision frozen until retry finishes publishing both business records.
    if (action === "approve") doc.approvalPending = true;
    return true;
  });
  try {
    const result = await run(state);
    await modify(request, record => {
      if (record.doc.lease?.id !== id || record.doc.draft.revision !== revision) {
        throw new LiveDraftError(409, "The draft changed during report preparation. Refresh before continuing.", owned(record));
      }
      if (action === "prepare") record.doc.preparedRevision = revision;
      else {
        record.doc.approvedRevision = revision;
        record.doc.approvalPending = false;
      }
      record.doc.lease = null;
      return true;
    });
    return result;
  } catch (error) {
    await modify(request, record => {
      if (record.doc.lease?.id !== id) return false;
      record.doc.lease = null;
      return true;
    }).catch(() => { /* A worker outage releases the lease on expiry. */ });
    throw error;
  }
}
