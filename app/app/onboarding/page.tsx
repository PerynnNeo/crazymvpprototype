import DiscoveryEntry from "@/components/live-discovery/DiscoveryEntry";

export default async function OnboardingPage({ searchParams }: {
  searchParams: Promise<{ demo?: string }>;
}) {
  return <DiscoveryEntry rehearsal={(await searchParams).demo === "brightpath"} />;
}
