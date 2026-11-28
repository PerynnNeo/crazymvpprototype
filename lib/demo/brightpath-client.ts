/** The rehearsal belongs to the current tab. Ordinary product calls use fetch as usual. */
const ACTIVE = "oriant-brightpath-rehearsal";
export const REHEARSAL_STATE = "oriant-brightpath-rehearsal-v1";
export const REHEARSAL_JOURNEY = "oriant-brightpath-journey";

export function isBrightPathRehearsal(): boolean {
  try {
    return typeof window !== "undefined" && window.sessionStorage.getItem(ACTIVE) === "yes";
  } catch { return false; }
}

export function startBrightPathRehearsal(): void {
  window.sessionStorage.setItem(ACTIVE, "yes");
}

export function endBrightPathRehearsal(): void {
  for (const key of [ACTIVE, REHEARSAL_STATE, REHEARSAL_JOURNEY, "oriant-brightpath-validation-v1"]) {
    window.sessionStorage.removeItem(key);
  }
}

/** Navigation surfaces that have their own rehearsal presentation or explicit sample lane. */
export function rehearsalHref(href: string): string {
  if (!isBrightPathRehearsal()) return href;
  const url = new URL(href, window.location.origin);
  const path = url.pathname;
  if (path === "/app/setup" || path.startsWith("/app/onboarding") || path.startsWith("/app/discovery")) {
    return "/app/onboarding?demo=brightpath";
  }
  const steps: Record<string, string> = {
    "/app/build": "/app/brightpath/build", "/app/sandbox": "/app/brightpath/sandbox", "/app/deploy": "/app/brightpath/activation",
  };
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
