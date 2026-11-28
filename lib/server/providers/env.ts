/**
 * Provider configuration. All keys live server-side only (never sent to the
 * browser). A provider with no key runs in "fixture" mode and is honestly
 * labeled as such in the provider trace and the UI.
 */
import { isMarketingSite } from "@/lib/site-mode";

export interface ProviderEnv {
  aiand: { key?: string; baseUrl?: string; model: string };
  nosana: { key?: string; whisperUrl?: string };
  elevenlabs: { key?: string; voiceId?: string; model: string };
  doubleword: { key?: string; baseUrl?: string; model: string };
  daytona: { key?: string; apiUrl: string };
  supabase: { url?: string; anonKey?: string; serviceRoleKey?: string };
}

export function providerEnv(): ProviderEnv {
  /* Marketing hardening: the public deployment must never hold live
     provider credentials. Even if keys are present in the environment,
     marketing mode reports every provider as absent, so nothing can spend
     credit or reach an external service. */
  if (isMarketingSite()) {
    return {
      aiand: { model: "" },
      nosana: {},
      elevenlabs: { model: "" },
      doubleword: { model: "" },
      daytona: { apiUrl: "" },
      supabase: {},
    };
  }
  return {
    aiand: {
      key: process.env.AIAND_API_KEY || undefined,
      baseUrl: (process.env.AIAND_BASE_URL || "").replace(/\/$/, "") || undefined,
      model: process.env.AIAND_MODEL || "",
    },
    nosana: {
      key: process.env.NOSANA_API_KEY || undefined,
      whisperUrl: process.env.NOSANA_WHISPER_URL || undefined,
    },
    elevenlabs: {
      key: process.env.ELEVENLABS_API_KEY || undefined,
      voiceId: process.env.ELEVENLABS_VOICE_ID || undefined,
      model: process.env.ELEVENLABS_MODEL_ID || "eleven_multilingual_v2",
    },
    doubleword: {
      key: process.env.DOUBLEWORD_API_KEY || undefined,
      baseUrl: (process.env.DOUBLEWORD_BASE_URL || "").replace(/\/$/, "") || undefined,
      model: process.env.DOUBLEWORD_MODEL || "",
    },
    daytona: {
      key: process.env.DAYTONA_API_KEY || undefined,
      apiUrl: (process.env.DAYTONA_API_URL || "https://app.daytona.io/api").replace(/\/$/, ""),
    },
    supabase: {
      url: process.env.NEXT_PUBLIC_SUPABASE_URL || undefined,
      anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || undefined,
      serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || undefined,
    },
  };
}

export function aiandLive() { const e = providerEnv().aiand; return !!(e.key && e.baseUrl && e.model); }
export function nosanaLive() { const e = providerEnv().nosana; return !!e.whisperUrl; }
export function elevenLabsLive() { const e = providerEnv().elevenlabs; return !!(e.key && e.voiceId); }
export function elevenLabsSttLive() { return !!providerEnv().elevenlabs.key; }
export function doublewordLive() { const e = providerEnv().doubleword; return !!(e.key && e.baseUrl && e.model); }
export function daytonaLive() { const e = providerEnv().daytona; return !!e.key; }
export function supabaseLive() { const e = providerEnv().supabase; return !!(e.url && (e.serviceRoleKey || e.anonKey)); }

/** Safe summary for the UI — booleans only, never key material. */
export function providerStatus() {
  return {
    aiand: aiandLive(), nosana: nosanaLive(),
    doubleword: doublewordLive(), elevenlabs: elevenLabsLive(), daytona: daytonaLive(), supabase: supabaseLive(),
  };
}
