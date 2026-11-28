/** The rehearsal belongs to the current tab. Ordinary product calls use fetch as usual. */
const ACTIVE = "oriant-brightpath-rehearsal";
export const REHEARSAL_STATE = "oriant-brightpath-rehearsal-v1";
export const REHEARSAL_JOURNEY = "oriant-brightpath-journey";
export type RehearsalCompany = "brightpath" | "bakehouse" | "harborline";
export function activeRehearsal(): RehearsalCompany | null {
  try {
    const value = typeof window === "undefined" ? null : window.sessionStorage.getItem(ACTIVE);
    if (value === "yes") return "brightpath";
    return value === "bakehouse" || value === "harborline" ? value : null;
  } catch { return null; }
}
export const isBakehouseRehearsal = () => activeRehearsal() === "bakehouse";
export const isHarborlineRehearsal = () => activeRehearsal() === "harborline";
export const usesPresentationCall = () => isBakehouseRehearsal() || isHarborlineRehearsal();
export function rehearsalEntry() {
  return "/app/onboarding?demo=" + (activeRehearsal() ?? "brightpath");
}
export function rehearsalJourneyKey() {
  return `oriant-${activeRehearsal() ?? "brightpath"}-journey`;
}
export function rehearsalStateKey() {
  return usesPresentationCall() ? `oriant-${activeRehearsal()}-v1` : REHEARSAL_STATE;
}

export function isBrightPathRehearsal(): boolean {
  return activeRehearsal() !== null;
}

export function startBrightPathRehearsal(company: RehearsalCompany = "brightpath"): void {
  window.sessionStorage.setItem(ACTIVE, company === "brightpath" ? "yes" : company);
}

export function endBrightPathRehearsal(): void {
  const desk = isHarborlineRehearsal() ? "oriant-harborline-invoice-v1" :
    isBakehouseRehearsal() ? "oriant-bakehouse-order-v1" : "oriant-brightpath-validation-v1";
  if (isHarborlineRehearsal()) window.sessionStorage.removeItem("oriant-harborline-runtime-v1");
  for (const key of [rehearsalStateKey(), rehearsalJourneyKey(), desk, ACTIVE]) {
    window.sessionStorage.removeItem(key);
  }
}

/** Navigation surfaces that have their own rehearsal presentation or explicit sample lane. */
export function rehearsalHref(href: string): string {
  if (!isBrightPathRehearsal()) return href;
  const url = new URL(href, window.location.origin);
  const path = url.pathname;
  if (path === "/app/setup" || path.startsWith("/app/onboarding") || path.startsWith("/app/discovery")) {
    return rehearsalEntry();
  }
  if (isHarborlineRehearsal()) {
    if (path.startsWith("/app/workspace")) {
      url.searchParams.set("live", "1");
      url.searchParams.set("demo", "harborline");
      return path + url.search + url.hash;
    }
    return href;
  }
  const steps: Record<string, string> = {
    "/app/build": "/app/brightpath/build", "/app/sandbox": "/app/brightpath/sandbox", "/app/deploy": "/app/brightpath/activation",
  };
  if (isBakehouseRehearsal() && (path === "/app/integrations" || path === "/app/build" || path === "/app/sandbox" || path === "/app/deploy" || path.startsWith("/app/workspace"))) {
    return "/app/bakehouse/orders";
  }
  if (path.startsWith("/app/workspace")) {
    url.searchParams.set("live", "0");
    return url.pathname + url.search + url.hash;
  }
  return steps[path] ?? href;
}

export async function rehearsalFetch(input: string, init?: RequestInit): Promise<Response> {
  if (!isBrightPathRehearsal()) return fetch(input, init);
  const { respondToRehearsal } = await import("./brightpath-scenario");
  if (init?.signal?.aborted) throw new DOMException("Request aborted", "AbortError");
  return respondToRehearsal(input, init);
}
