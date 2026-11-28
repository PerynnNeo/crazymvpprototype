"use client";
/**
 * SideNav — Oriant.ai wordmark + the four phases (Discovery / Plan / Build /
 * Operate). The active phase expands to show its sub-steps; locked phases
 * are visible but disabled until the journey reaches them (spec §4).
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { useDemoStore } from "@/lib/mock/store";
import { NAV_SECTIONS, atLeast } from "@/lib/mock/state-machine";
import { isHarborlineRehearsal, rehearsalHref } from "@/lib/demo/brightpath-client";
import type { ShellLane } from "@/components/live/route-lane";
import BrandLogo from "@/components/brand/BrandLogo";
import styles from "./shell.module.css";

export default function SideNav({
  ready,
  lane,
}: {
  ready: boolean;
  /** Null while the shell has not resolved the lane yet — claim nothing. */
  lane: ShellLane | null;
}) {
  const journey = useDemoStore((s) => s.journey);
  const callInProgress = useDemoStore((s) => s.onboarding.callInProgress);
  const pathname = usePathname();
  const router = useRouter();
  const harborline = ready && isHarborlineRehearsal();
  const sections = NAV_SECTIONS;
  const hrefFor = (route: string) => ready ? rehearsalHref(route) : route;

  return (
    <nav className={styles.nav} aria-label="Product phases">
      <Link href="/" className={styles.wordmark} aria-label="Oriant home">
        <span className={styles.wordmarkFull}>
          <BrandLogo variant="lockup" size={24} />
        </span>
        <span className={styles.wordmarkStar}>
          <BrandLogo variant="star" size={26} />
        </span>
      </Link>

      {sections.map((section, i) => {
        const unlocked = ready && atLeast(journey, section.min);
        const isActive =
          pathname.startsWith(hrefFor(section.route).split("?")[0]) ||
          section.children.some((c) => pathname === hrefFor(c.route).split("?")[0] || pathname.startsWith(c.route + "/"));
        // a section is "done" when the journey has moved past every child gate
        const nextSection = sections[i + 1];
        const done = ready && nextSection ? atLeast(journey, nextSection.min) && !isActive : false;

        return (
          <div key={section.id} className={styles.navSection}>
            <button
              type="button"
              className={`${styles.navHead} ${isActive ? styles.navHeadActive : ""}`}
              disabled={!unlocked}
              onClick={() => router.push(hrefFor(section.route))}
              aria-current={isActive ? "true" : undefined}
            >
              <span
                className={`${styles.navNum} ${
                  isActive ? styles.navNumActive : done ? styles.navNumDone : ""
                }`}
                aria-hidden
              >
                {done ? <Check size={12} /> : i + 1}
              </span>
              <span>{section.label}</span>
            </button>

            {isActive && section.children.length > 0 && (
              <div className={styles.navChildren}>
                {section.children.map((child) => {
                  const childUnlocked = ready && atLeast(journey, child.min);
                  const callLocked = callInProgress && (
                    child.route === "/app/onboarding"
                    || child.route === "/app/discovery"
                    || child.route === "/app/discovery/review"
                  );
                  const childActive = pathname === hrefFor(child.route).split("?")[0];
                  const childEnabled = childUnlocked && !callLocked;
                  if (!childEnabled) {
                    return (
                      <span
                        key={child.route}
                        className={`${styles.navChild} ${styles.navChildLocked}`}
                        aria-disabled="true"
                        title={callLocked ? "Available after your call" : "Complete the earlier step to unlock this"}
                      >
                        {child.label}
                      </span>
                    );
                  }
                  return (
                    <Link
                      key={child.route}
                      href={hrefFor(child.route)}
                      className={`${styles.navChild} ${
                        childActive ? styles.navChildActive : ""
                      }`}
                      aria-current={childActive ? "page" : undefined}
                    >
                      {child.label}
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

      {/* Lane-aware, because this footer used to assert "No live systems are
          connected" unconditionally — around /app/build showing a real
          deployment and around Operate screens reading the real runtime. Each
          lane gets only the sentence that is true of it, and a refused lane
          gets neither: the page beside it is explaining that no screen was
          chosen at all. */}
      {lane === "demo" && (
        <div className={styles.navFoot} data-demo-label>
          <span className="oa-demo-badge">{harborline && journey === "active_workspace" ? "Isolated workspace" : "Sandbox"}</span>
          <p className="oa-sub" style={{ fontSize: 11.5 }}>
            {harborline ? "Contractor correspondence stays in this workspace. Finance controls payments." : "Customer messages stay in this workspace."}
          </p>
        </div>
      )}
      {lane === "live" && (
        <div className={styles.navFoot}>
          <span className="oa-tag oa-tag--amber">Your workspace</span>
          <p className="oa-sub" style={{ fontSize: 11.5 }}>
            This is your own workforce. What you approve here really happens.
          </p>
        </div>
      )}
    </nav>
  );
}
