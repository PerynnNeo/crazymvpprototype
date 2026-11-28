import type { Metadata } from "next";
import { cookies } from "next/headers";
import "./app.css";
import AppShell from "@/components/mock/shell/AppShell";

export const metadata: Metadata = {
  title: "Oriant.ai - Workspace",
  description:
    "Interactive product demo: guided discovery, an approvable company report, an AI workforce plan, sandbox testing and an owner-controlled operations workspace.",
  robots: { index: false },
};

/* Marketing hardening: evaluated per request (never prerendered), so the
   SITE_MODE guard below always runs server-side — defense in depth behind
   the middleware redirect. */
export const dynamic = "force-dynamic";

export default async function MockAppLayout({ children }: { children: React.ReactNode }) {
  const livePlanner = (await cookies()).has("oriant-live-plan");
  return <AppShell livePlanner={livePlanner}>{children}</AppShell>;
}
