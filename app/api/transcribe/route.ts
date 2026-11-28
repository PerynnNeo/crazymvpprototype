import { guidedVoiceBody, guidedVoiceError } from "@/lib/server/guided-voice-input";
import { reservePresentationCall } from "@/lib/server/gpt-live";
import { elevenLabsSttLive, nosanaLive } from "@/lib/server/providers/env";
import { transcribe } from "@/lib/server/providers/nosana";

/** Return text for owner review. The guided answer endpoint saves the confirmed wording. */
export async function POST(request: Request) {
  try {
    const input = await guidedVoiceBody(request, "multipart/form-data", 16 * 1024 * 1024);
    const form = await input.formData().catch(() => null);
    const file = form?.get("audio");
    if (!(file instanceof Blob) || !file.size) {
      return Response.json({ ok: false, error: "No audio received." }, { status: 400 });
    }
    if (nosanaLive() || elevenLabsSttLive()) await reservePresentationCall(request, "guided");
    const result = await transcribe(file);
    return Response.json(result, { status: result.ok ? 200 : 502 });
  } catch (error) {
    return guidedVoiceError(error);
  }
}
