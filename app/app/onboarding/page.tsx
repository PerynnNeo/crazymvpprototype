import DiscoveryEntry from "@/components/live-discovery/DiscoveryEntry";

export default async function OnboardingPage({ searchParams }: {
  searchParams: Promise<{ demo?: string }>;
}) {
  const { demo } = await searchParams;
  return <DiscoveryEntry company={demo === "brightpath" || demo === "bakehouse" || demo === "harborline" ? demo : null} />;
}
