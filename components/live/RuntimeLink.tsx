"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { isHarborlineRehearsal, rehearsalHref } from "@/lib/demo/brightpath-client";

export default function RuntimeLink({ href, ...props }: ComponentProps<typeof Link>) {
  const scoped = typeof href === "string" && href.startsWith("/app/workspace") && isHarborlineRehearsal();
  return <Link {...props} href={scoped ? rehearsalHref(href) : href} />;
}
