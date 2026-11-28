import { LiveDelegations, type LiveEnvelope, type ToolCall } from "./liveDelegations";
import { LIVE_FIELDS, nextCompanyQuestion, type LiveDraft, type LiveField } from "@/lib/live-discovery";

type Changes = Partial<Record<LiveField, string>>;
type Origin = { draft: LiveDraft; order: number };
function parseChanges(call: ToolCall): Changes {
  if (call.name !== "update_discovery_draft") throw new Error("Unknown discovery tool.");
  const entries: unknown = JSON.parse(call.arguments)?.changes;
  if (!Array.isArray(entries) || !entries.length || entries.length > LIVE_FIELDS.length) throw new Error("Invalid number of draft fields.");
  const changes: Changes = {};
  for (const entry of entries) {
    if (!entry || !LIVE_FIELDS.includes(entry.field) || typeof entry.value !== "string") throw new Error("Invalid draft field.");
    const field: LiveField = entry.field;
    if (Object.hasOwn(changes, field) || entry.value.length > (field === "workflow_steps" ? 8000 : 2400)) throw new Error("Invalid draft field value.");
    changes[field] = entry.value.trim();
  }
  return changes;
}

/** Each delegation owns the revision visible when it started, independent of tool latency. */
export class DraftTool {
  private draft: LiveDraft;
  private readonly delegations: LiveDelegations<Origin>;
  private voiceWrites = new Map<LiveField, { value: string; order: number }>();

  constructor(draft: LiveDraft, private callbacks: {
    send: (event: object) => void;
    publish: (draft: LiveDraft) => void;
    warn: (message: string) => void;
    write: (revision: number, id: string, changes: Changes) => Promise<{ status: number; draft?: LiveDraft }>;
  }) {
    this.draft = draft;
    this.delegations = new LiveDelegations({
      origin: order => ({ draft: this.draft, order }), send: callbacks.send, warn: callbacks.warn,
      apply: (call, origin) => this.apply(call, origin),
    });
  }

  sync(draft: LiveDraft) {
    if (draft.revision <= this.draft.revision) return;
    // An editor or another tab can change a field without going through GPT-Live.
    for (const field of LIVE_FIELDS) {
      if (draft.fields[field] !== this.draft.fields[field]) this.voiceWrites.delete(field);
    }
    this.draft = draft;
  }

  drain() { return this.delegations.drain(); }
  finishPending() { return this.delegations.finishPending(); }
  receive(event: LiveEnvelope) { this.delegations.receive(event); }

  private async apply(call: ToolCall, origin: Origin) {
    const proposed = parseChanges(call);
    for (let attempt = 0; attempt < 3; attempt++) {
      const changes: Changes = {};
      const conflicts: LiveField[] = [];
      for (const field of LIVE_FIELDS) {
        const value = proposed[field];
        if (value === undefined) continue;
        const voice = this.voiceWrites.get(field);
        const superseded = voice && voice.order > origin.order;
        const manualEdit = this.draft.fields[field] !== origin.draft.fields[field] && voice?.value !== this.draft.fields[field];
        if (superseded || manualEdit) conflicts.push(field);
        else changes[field] = value;
      }
      const fields = Object.keys(changes) as LiveField[];
      if (fields.length) {
        const result = await this.callbacks.write(this.draft.revision, call.call_id, changes);
        if (result.draft) {
          this.sync(result.draft);
          this.callbacks.publish(this.draft);
        }
        if (result.status === 409 && result.draft) continue;
        if (result.status !== 200 || !result.draft) throw new Error("Unconfirmed save");
        for (const field of fields) {
          if (this.draft.fields[field] === changes[field]) this.voiceWrites.set(field, { value: this.draft.fields[field], order: origin.order });
          else conflicts.push(field);
        }
      }
      if (conflicts.length) this.callbacks.warn("A newer correction was kept. Check the saved draft before continuing.");
      return { status: conflicts.length ? "newer_edit_kept" : "saved", revision: this.draft.revision,
        nextQuestion: nextCompanyQuestion(this.draft),
        fields: Object.fromEntries(Object.keys(proposed).map(key => {
          const value = this.draft.fields[key as LiveField];
          return [key, value.length > 220 ? value.slice(0, 220) + "…" : value];
        })), conflicts };
    }
    throw new Error("Draft changed repeatedly");
  }
}
