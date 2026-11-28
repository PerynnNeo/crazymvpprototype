"use client";
/**
 * script.ts — the ordered auto-play journey ("Do it for me").
 *
 * Each stop navigates to a route, triggers that screen's real interaction
 * (dispatching a bus command so voice / generation / build / sandbox /
 * activation animations actually play), then waits on demo-store state before
 * moving on. Every animated stop has a deterministic store-action fallback so
 * the run can never stall, ending on the Operate workspace.
 */
import type { ApStop } from "./engine";
import { atLeast } from "@/lib/mock/state-machine";
import { AGENT, RECOMMENDED_APP_IDS, SCENARIO } from "@/lib/mock/fixtures/ids";
import { REPORT_FACTS } from "@/lib/mock/fixtures/company-report";
import { DISCOVERY_QUESTIONS } from "@/lib/mock/fixtures/discovery-questions";

/**
 * Command names dispatched to cooperating screens over the bus.
 *
 * ONLY THREE OF THESE ARE LISTENED FOR. `onboarding`, `leancanvas` and `sandbox`
 * have a `useApCommand` handler (OnboardingFlow, LeanCanvasFlow, SandboxScreen).
 * `discovery` and `activate` have NONE — grep the repo — and the two stops that
 * dispatched them therefore sat through their whole timeout (34s and 16s) on a
 * motionless screen before their fallback snapped the state forward. Both stops
 * now drive their screens directly and neither dispatches, so these two names
 * are kept only so a screen that grows a handler later has one to answer to.
 * Dispatching them today does nothing at all.
 */
export const AP = {
  onboarding: "ap:onboarding",
  leancanvas: "ap:leancanvas",
  sandbox: "ap:sandbox",
  /** No listener. See the note above before reaching for either of these. */
  discovery: "ap:discovery",
  activate: "ap:activate",
} as const;

/** Recovery agent design answers (mirrors the fast-forward fixture in store). */
const RECOVERY_ANSWERS = {
  objective: "Coordinate high-value complaint resolution without financial commitments.",
  trigger: "Complaint marked high severity, or a high-value customer requests compensation.",
  inputs: "HubSpot customer history, job record, invoice status, technician notes.",
  decisions: "Draft resolution and proposed compensation for owner review.",
  permittedActions: "Gather context, draft resolutions, request technician information.",
  escalation: "Escalate when information is missing or sentiment remains highly negative.",
  systems: "HubSpot, Gmail, QuickBooks, Slack.",
  successCriteria: "Owner receives a complete, approvable resolution within one business day.",
};

export const AUTOPILOT_STOPS: ApStop[] = [
  {
    label: "Starting a fresh demo",
    run: async (ctx) => {
      ctx.s().resetDemo();
      await ctx.delay(350);
      await ctx.go("/app/onboarding/guided", 750);
    },
    pause: 400,
  },
  {
    label: "Onboarding: loading the demo company",
    run: async (ctx) => {
      ctx.dispatch(AP.onboarding);
      const ok = await ctx.wait((s) => s.onboarding.completed, 8000);
      if (!ok) {
        const s = ctx.s();
        s.setMode("assist");
        s.useDemoCompany();
        s.captureSection("automation-preference");
        s.acceptConsent();
        s.captureSection("consent");
        s.completeOnboarding();
      }
    },
    pause: 500,
  },
  {
    label: "Lean Canvas: the business on one page",
    route: "/app/onboarding/lean-canvas",
    run: async (ctx) => {
      ctx.dispatch(AP.leancanvas);
      const ok = await ctx.wait((s) => s.leanCanvas.completed, 8000);
      if (!ok) {
        const s = ctx.s();
        s.fillCanvasFromDemo();
        s.setCanvasSource("guided");
        s.completeCanvas();
      }
    },
    pause: 500,
  },
  {
    /* THE VOICE CALL IS A SCREEN, AND THE RECORDING NEVER SHOWED IT.
       The journey a real owner walks is onboarding -> lean canvas -> voice call
       -> discovery review -> report. This script went straight from the canvas
       to /app/discovery, so /app/onboarding/voice-call — the guided interview
       that is the product's opening act — appeared nowhere in the video. */
    label: "Voice call: Oriant interviews the owner",
    route: "/app/onboarding/voice-call",
    run: async (ctx) => {
      // The screen drives itself once the journey allows it; this stop exists to
      // put it on camera and hold long enough to read, not to script it.
      ctx.s().setJourney("discovery");
      await ctx.delay(4200);
    },
    pause: 500,
  },
  {
    /* The evidence check between the interview and the report. VoiceDiscoveryCall
       itself routes here on completion (router.push("/app/discovery/review")),
       so skipping it made the recording take a path the product does not. */
    label: "Discovery review: checking the evidence",
    route: "/app/discovery/review",
    run: async (ctx) => {
      await ctx.delay(2600);
    },
    pause: 400,
  },
  {
    label: "Discovery: the answers Oriant captured",
    route: "/app/discovery",
    run: async (ctx) => {
      /* NO LONGER WAITS 34 SECONDS FOR NOTHING. This stop used to dispatch
         AP.discovery and wait up to 34s for the journey to reach report_review.
         Nothing anywhere listens for AP.discovery — grep the repo, there is no
         useApCommand for it — so the dispatch was inert and the wait always ran
         to its full timeout. The recording therefore held still on this screen
         for over half a minute and then snapped to a finished interview, which
         is what "skips a few steps" looks like from the outside.
         The answers are now confirmed one at a time with a beat between them, so
         the capture is something you can watch happen. */
      const s = ctx.s();
      for (const q of DISCOVERY_QUESTIONS) {
        if (!s.discovery.answers[q.id]) {
          s.confirmAnswer(q.id, q.answer);
          await ctx.delay(260);
        }
      }
      await ctx.delay(900);
      ctx.s().completeDiscovery();
      await ctx.wait((st) => atLeast(st.journey, "report_review"), 6000);
    },
    pause: 700,
  },
  {
    label: "Company report: approving Gate 1",
    route: "/app/discovery/report",
    run: async (ctx) => {
      await ctx.delay(1500); // let the report be read on screen
      ctx.s().confirmFacts(REPORT_FACTS.map((f) => f.id));
      await ctx.delay(1300); // facts turn confirmed
      ctx.s().approveReport();
      await ctx.wait((s) => s.report.status === "approved", 6000);
    },
    pause: 600,
  },
  {
    label: "Planner: designing the workforce",
    route: "/app/planner",
    run: async (ctx) => {
      // The planner auto-generates on mount; watch the 5 stages play.
      await ctx.wait((s) => atLeast(s.journey, "plan_review") && s.plan.agents.length > 0, 18000);
      await ctx.delay(1500);
      const s = ctx.s();
      s.markAgentConfigured(AGENT.admin);
      s.markAgentConfigured(AGENT.marketing);
      s.markAgentConfigured(AGENT.finance);
      s.submitDesignAnswers(AGENT.recovery, RECOVERY_ANSWERS);
      s.approveAgentDesign(AGENT.recovery);
      await ctx.delay(1600);
    },
    pause: 400,
  },
  {
    label: "Confirming the plan: Gate 2",
    run: async (ctx) => {
      ctx.s().approvePlan();
      await ctx.wait((s) => s.plan.status === "approved", 6000);
      // Held on the plan page so the approved banner is legible before the
      // route changes; it used to be replaced within the same beat.
      await ctx.delay(1200);
    },
    pause: 500,
  },
  {
    /* THE WHOLE INTEGRATIONS STEP WAS MISSING FROM THE RECORDING.
       The sidebar lists it under Plan, the plan page's own approved banner says
       "Next, connect the tools your agents need" and links here, and it is the
       gate an owner cannot pass without — yet the script went from Gate 2
       straight to /app/build, so the video jumped from approving a plan to
       building agents with the connection step nowhere in it. */
    label: "Integrations: connecting the tools the plan needs",
    route: "/app/integrations",
    run: async (ctx) => {
      await ctx.delay(1800); // the cards and the readiness bar, before anything moves
      const s = ctx.s();
      // Connected one at a time rather than in a batch: the readiness bar
      // advancing per tool is the point of the screen, and a single set() would
      // fill it in one frame.
      for (const id of RECOMMENDED_APP_IDS) {
        s.markConnected(id);
        await ctx.delay(700);
      }
      await ctx.delay(1400); // "N of N ready" and the Continue button
    },
    pause: 500,
  },
  {
    label: "Agent Factory: building the packages",
    route: "/app/build",
    run: async (ctx) => {
      // Build auto-starts and streams per-agent jobs; wait for all to finish.
      await ctx.wait((s) => atLeast(s.journey, "sandbox_ready"), 28000);
      await ctx.delay(1400);
    },
    timeout: 28000,
    pause: 400,
  },
  {
    label: "Sandbox: testing a real scenario",
    route: "/app/sandbox",
    run: async (ctx) => {
      ctx.dispatch(AP.sandbox); // runs the complaint scenario, auto-approves the pause
      const ok = await ctx.wait((s) => s.sandbox.phase === "completed", 28000);
      if (!ok) {
        const s = ctx.s();
        s.startSandboxRun(SCENARIO.complaint);
        s.completeSandboxRun();
      }
      await ctx.delay(1400);
      ctx.s().finishValidation();
      await ctx.wait((s) => atLeast(s.journey, "ready_to_activate"), 6000);
    },
    timeout: 28000,
    pause: 600,
  },
  {
    label: "Activation: bringing the workforce live",
    route: "/app/deploy",
    run: async (ctx) => {
      const s = ctx.s();
      s.setChecklistValue("warnings", true);
      s.setChecklistValue("owners", true);
      s.setChecklistValue("schedules", true);
      s.setChecklistValue("systems", true);
      s.setChecklistValue("channels", "In-app, WhatsApp, Email digest");
      await ctx.delay(1600); // show the ticked checklist
      /* SAME DEAD DISPATCH AS DISCOVERY HAD. AP.activate has no listener either,
         so this waited the full 16 seconds on a motionless screen and then
         jumped to an activated workforce — the activation itself never played.
         Driven directly now, with the two phases separated so the transition is
         something the camera catches. */
      const st = ctx.s();
      st.beginActivation();
      await ctx.delay(2600); // the activating state on screen
      st.completeActivation();
      await ctx.wait((s) => s.journey === "active_workspace", 6000);
    },
    pause: 800,
  },
  {
    label: "Operate: your workforce is live",
    route: "/app/workspace",
    run: async (ctx) => {
      ctx.s().setTeam("overview");
      await ctx.delay(1400);
    },
    pause: 200,
  },
];
