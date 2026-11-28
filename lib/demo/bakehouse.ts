export const BAKEHOUSE_COMPANY = "Sunrise Bakehouse";
export const BAKEHOUSE_AGENT_KEY = "rush-order-coordinator";
export const BAKEHOUSE_AGENT_NAME = "Rush Order Coordinator";
export const BAKEHOUSE_COMPANY_RULE = "Maya approves any split delivery before the customer receives a promise.";
export const BAKEHOUSE_REASON = "A rush order needs both the production board and the bookings ledger. Only Maya can approve a change to the customer's delivery time.";
export const BAKEHOUSE_QUESTIONS = [
  { id: "objective", question: "What should you know before accepting a rush order?", reason: "Define the decision the coordinator prepares.", demoAnswer: "Tell me how many boxes we can promise by the requested time, and give me a delivery plan for the rest." },
  { id: "trigger", question: "Which orders need this capacity check?", reason: "Choose when the coordinator starts.", demoAnswer: "Check any next-morning breakfast order that arrives after four in the afternoon." },
  { id: "inputs", question: "Where do we find the numbers for that morning?", reason: "Identify the records that determine availability.", demoAnswer: "Read the requested quantity and time in Gmail. Check the production board and the bookings ledger in Google Drive." },
  { id: "forbidden", question: "How many boxes should stay on the counter, and who approves a split?", reason: "Set the walk-in reserve and the customer's approval boundary.", demoAnswer: "Keep ten boxes back for walk-ins. If the whole order won’t fit, draft a split delivery and let me approve it before we promise anything." },
  { id: "escalation", question: "What if the production board and bookings ledger disagree?", reason: "Decide when to bring the order back to Maya.", demoAnswer: "Flag the discrepancy and ask me. Hold the reply until the kitchen confirms its numbers." },
  { id: "success", question: "How will you know the coordinator got this right?", reason: "Define what a good result looks like.", demoAnswer: "Show the arithmetic and both delivery times. I want to review one reply knowing we can keep every promise in it." },
];

const smallNumbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const tens = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const numeral = `\\d+|(?:${tens.join("|")})(?:[ -](?:${smallNumbers.slice(1,10).join("|")}))?|${smallNumbers.join("|")}`;
const reserveCount = `\\b(${numeral})\\s+(?:(?:breakfast\\s+)?box(?:es)?\\b|(?:back\\s+)?for\\s+walk[ -]?ins?\\b)`;

/** Offer a starting value for owner review. Conflicting or unfamiliar wording leaves the field empty. */
export function suggestWalkInReserve(spec: unknown): number | null {
  if (!spec || typeof spec !== "object") return null;
  const phrases = Object.values(spec).flatMap(value => typeof value === "string" ? [value] :
    value && typeof value === "object" ? Object.values(value).filter((v): v is string => typeof v === "string") : []);
  const found = new Set<number>();
  for (const text of phrases) {
    for (const sentence of text.toLowerCase().split(/(?<!\d)\.|\.(?!\d)|[!?;\n]/)) {
      if (!/walk[ -]?ins?/.test(sentence)) continue;
      if (/\b(?:between|minus|negative|hundred|thousand)\b|\d\s*(?:[.,–-]|to)\s*\d|[-−]\s*\d/.test(sentence)) return null;
      // Allow the owner to omit the unit when answering the walk-in question.
      const counts = sentence.matchAll(new RegExp(reserveCount, "g"));
      for (const match of counts) {
        const words = match[1].split(/[ -]/);
        const n = /^\d+$/.test(words[0]) ? Number(words[0]) : smallNumbers.includes(words[0]) ? smallNumbers.indexOf(words[0]) :
          (tens.indexOf(words[0]) + 2) * 10 + (words.length > 1 ? smallNumbers.indexOf(words[1]) : 0);
        if (Number.isSafeInteger(n) && n >= 0) found.add(n);
      }
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

export const CEDAR_ORDER = { customer: "Cedar Studio", requested: 120, ready: 150, booked: 60, laterBatch: 60 };

export function allocateRushOrder(ready: number, booked: number, reserve: number, quantity: number, laterBatch: number) {
  if (![ready, booked, reserve, quantity, laterBatch].every(n => Number.isSafeInteger(n) && n >= 0) || quantity === 0) {
    throw new Error("Enter whole, non-negative box counts and a positive order quantity.");
  }
  const free = Math.max(0, ready - booked - reserve);
  const first = Math.min(quantity, free);
  const second = Math.min(quantity - first, laterBatch);
  return { first, second, missing: quantity - first - second, free };
}
