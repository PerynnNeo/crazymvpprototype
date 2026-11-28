"use client";
/**
 * MobileNav — compact bottom navigation for ≤768px (spec §21).
 */
import { usePathname, useRouter } from "next/navigation";
import { Compass, FileText, Hammer, LayoutDashboard, Map } from "lucide-react";
import { useDemoStore } from "@/lib/mock/store";
import { NAV_SECTIONS, atLeast } from "@/lib/mock/state-machine";
import { isHarborlineRehearsal, rehearsalHref } from "@/lib/demo/brightpath-client";
import { invoiceSections } from "@/lib/demo/harborline-navigation";
import styles from "./shell.module.css";

const ICONS = [Compass, Map, Hammer, LayoutDashboard];

export default function MobileNav({ ready }: { ready: boolean }) {
  const journey = useDemoStore((s) => s.journey);
  const pathname = usePathname();
  const router = useRouter();
  const sections = ready && isHarborlineRehearsal() ? invoiceSections : NAV_SECTIONS;
  const hrefFor = (route: string) => ready ? rehearsalHref(route) : route;

  return (
    <nav className={styles.mobileBar} aria-label="Product phases">
      {sections.map((section, i) => {
        const Icon = section.id === "invoices" ? FileText : ICONS[i] ?? Compass;
        const unlocked = ready && atLeast(journey, section.min);
        const active =
          pathname.startsWith(hrefFor(section.route).split("?")[0]) ||
          section.children.some((c) => pathname.startsWith(hrefFor(c.route).split("?")[0]));
        return (
          <button
            key={section.id}
            type="button"
            className={`${styles.mobileItem} ${active ? styles.mobileItemActive : ""}`}
            disabled={!unlocked}
            onClick={() => router.push(hrefFor(section.route))}
            aria-current={active ? "true" : undefined}
          >
            <Icon size={17} aria-hidden />
            {section.label}
          </button>
        );
      })}
    </nav>
  );
}
