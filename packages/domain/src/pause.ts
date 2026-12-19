import { parseLevel, type Level } from "./level.ts";

/**
 * Telegram commands: `/pause <duration>`, `/resume`, `/consent [off]`, `/level [A1-C2]`,
 * `/save <word or phrase>`, `/ask <question>` (alias `/aside`).
 *
 * A pause stops everything the bot starts on its own (openers, follow-ups,
 * quizzes, the Saturday lesson message). Openers that fall in the pause are
 * logged as `paused`. The bot still answers when I write to it.
 */
const UNITS: Record<string, number> = {
  m: 60_000,
  min: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 7 * 86_400_000,
};

export const DEFAULT_PAUSE_MS = UNITS.d!;
export const MAX_PAUSE_MS = 30 * UNITS.d!;

/** "2d", "12h", "30m", "1w" -> milliseconds. */
export const parseDuration = (input: string): number | undefined => {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(m|min|h|d|w)\s*$/i.exec(input);
  if (!match) return undefined;
  const ms = Number(match[1]) * UNITS[match[2]!.toLowerCase()]!;
  return ms > 0 ? ms : undefined;
};

/**
 * The commands Telegram shows in its "/" menu (registered with setMyCommands).
 * `/aside` (alias of `/ask`) and `/start` work but aren't listed.
 */
export const MENU: ReadonlyArray<{ readonly command: string; readonly description: string }> = [
  { command: "ask", description: "Ask a question in English, outside the chat (reply to a message to ask about it)" },
  { command: "save", description: "Save a word or phrase to your vocab, e.g. /save nema veze" },
  { command: "level", description: "Show or set your level, e.g. /level B1" },
  { command: "pause", description: "Pause messages the bot starts, e.g. /pause 2d" },
  { command: "resume", description: "Resume after a pause" },
  { command: "consent", description: "Let the bot start conversations on its own (/consent off to stop)" },
];

export type Command =
  | { readonly kind: "pause"; readonly until: number }
  | { readonly kind: "resume" }
  | { readonly kind: "consent"; readonly on: boolean }
  /** No level: show the current one. */
  | { readonly kind: "level"; readonly level: Level | undefined }
  /** Save a word or phrase to the vocab, explained. */
  | { readonly kind: "save"; readonly phrase: string }
  /** A question in English, answered outside the conversation. */
  | { readonly kind: "ask"; readonly question: string }
  | { readonly kind: "invalid"; readonly command: string }
  | { readonly kind: "unknown"; readonly command: string };

/** Parse a slash command. Returns undefined for ordinary messages. */
export const parseCommand = (text: string, now: number): Command | undefined => {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return undefined;
  const [head = "", ...rest] = trimmed.split(/\s+/);
  const command = head.replace(/@.*$/, "").toLowerCase();
  const arg = rest.join(" ");
  switch (command) {
    case "/pause": {
      const ms = arg === "" ? DEFAULT_PAUSE_MS : parseDuration(arg);
      if (ms === undefined) return { kind: "invalid", command };
      return { kind: "pause", until: now + Math.min(ms, MAX_PAUSE_MS) };
    }
    case "/resume":
      return { kind: "resume" };
    case "/consent":
      return { kind: "consent", on: arg.toLowerCase() !== "off" };
    case "/level": {
      if (arg === "") return { kind: "level", level: undefined };
      const level = parseLevel(arg);
      return level ? { kind: "level", level } : { kind: "invalid", command };
    }
    case "/save": {
      const phrase = arg.trim().replace(/^["'„“”«»]+|["'„“”«».,!?]+$/g, "").trim();
      return phrase.length > 0 && phrase.length <= 100 ? { kind: "save", phrase } : { kind: "invalid", command };
    }
    case "/ask":
    case "/aside": {
      const question = arg.trim();
      return question.length > 0 && question.length <= 1000 ? { kind: "ask", question } : { kind: "invalid", command: "/ask" };
    }
    default:
      return { kind: "unknown", command };
  }
};

export const isPaused = (pauseUntil: number | null, now: number): boolean => pauseUntil !== null && now < pauseUntil;

/**
 * Whether the bot may start a conversation on its own right now: I must have
 * opted in to background use, and not be paused.
 */
export const mayInitiate = (state: { readonly consent: boolean; readonly pauseUntil: number | null }, now: number) =>
  state.consent && !isPaused(state.pauseUntil, now);
