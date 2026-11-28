import { reviewAnswerForFollowUp } from "@/lib/server/discovery-clarification-agent";
import { guidedVoiceBody, guidedVoiceError } from "@/lib/server/guided-voice-input";
import { reservePresentationCall } from "@/lib/server/gpt-live";
import { aiandLive } from "@/lib/server/providers/env";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const input = await guidedVoiceBody(request, "application/json", 32_768);
    const body = await input.json().catch(() => null);
    if (!body || !["onboarding", "interview"].includes(body.stage) ||
      typeof body.questionId !== "string" || !body.questionId.trim() || body.questionId.length > 200 ||
      typeof body.question !== "string" || !body.question.trim() || body.question.length > 2400 ||
      typeof body.answer !== "string" || !body.answer.trim() || body.answer.length > 8000) {
      return Response.json({ question: null, error: "Provide the current question and answer." }, { status: 400 });
    }
    if (aiandLive()) await reservePresentationCall(request, "guided");
    return Response.json(await reviewAnswerForFollowUp({
      stage: body.stage, questionId: body.questionId.trim(), question: body.question.trim(), answer: body.answer.trim(),
    }));
  } catch (error) {
    return guidedVoiceError(error);
  }
}
