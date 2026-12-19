/**
 * Which model and reasoning effort each job uses. From
 * docs/research/chatgpt-models.md: Terra (fast, natural writing) where I
 * wait for the answer or the job is light, Sol where Croatian grammar must be
 * judged correctly. Astra is not worth its plan usage here.
 *
 * Plan usage per token: Luna 1, Terra 10, Sol 20, Astra 80.
 */
import type { ModelChoice } from "@razgovor/chatgpt/PlanModel";

const TERRA = "gpt-6.1-terra";
const SOL = "gpt-6.2-sol";

export const MODELS = {
  /** Petra's reply: I'm waiting for it. */
  reply: { model: TERRA, effort: "low" },
  /** Openers and follow-ups: same voice as the chat. */
  opener: { model: TERRA, effort: "low" },
  /** Translate, simpler, hint: I'm waiting for it. */
  button: { model: TERRA, effort: "low" },
  /** Petra's week: creative, once a week. */
  timeline: { model: TERRA, effort: "medium" },
  /** The running conversation summary: rewriting, in the background. */
  summary: { model: TERRA, effort: "medium" },
  /** Mistakes, vocab use, facts: accuracy matters most, latency doesn't. */
  analysis: { model: SOL, effort: "medium" },
  /** Grading lesson answers: the same judgement as the analysis. */
  grades: { model: SOL, effort: "medium" },
  /** /save: the general form and grammar note must be right, and I'm waiting. */
  phrase: { model: SOL, effort: "low" },
  /** /ask: a grammar answer must be right, and I'm waiting. */
  aside: { model: SOL, effort: "low" },
  /** The grammar explanation must be right; a few per week. */
  lesson: { model: SOL, effort: "high" },
} as const satisfies Record<string, ModelChoice>;

export type Job = keyof typeof MODELS;
