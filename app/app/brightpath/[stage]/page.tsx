import { notFound } from "next/navigation";
import BrightPathValidation from "@/components/mock/sandbox/BrightPathValidation";

export default async function RehearsalValidationPage({ params }: { params: Promise<{ stage: string }> }) {
  const { stage } = await params;
  if (stage !== "build" && stage !== "sandbox" && stage !== "activation") notFound();
  return <BrightPathValidation key={stage} stage={stage} />;
}
