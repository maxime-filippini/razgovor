/**
 * Reply logging for every message the bot initiates (openers, quizzes,
 * lesson links). Data for the future accountability app.
 *
 * - The first message I send after an initiated message, before the next one
 *   goes out, answers it.
 * - A Telegram reply-to on an older initiated message links to that one instead.
 * - When the next initiated message goes out, a still-pending one becomes
 *   `unanswered`.
 * - Openers that fall in a pause are logged as `paused` and never sent.
 */
export type InitiatedStatus = "pending" | "answered" | "unanswered" | "paused" | "failed";

export interface Initiated {
  readonly id: string;
  readonly telegramId: number | null;
  readonly sentAt: number;
  readonly status: InitiatedStatus;
}

export interface LogUpdate {
  readonly id: string;
  readonly status: InitiatedStatus;
  readonly answeredAt?: number;
  readonly latencyMs?: number;
  readonly answerMessageId?: number;
}

/** A new initiated message is going out: everything still pending is now unanswered. */
export const onInitiatedSent = (log: ReadonlyArray<Initiated>): Array<LogUpdate> =>
  log.filter((row) => row.status === "pending").map((row) => ({ id: row.id, status: "unanswered" }));

export interface UserMessage {
  readonly messageId: number;
  readonly at: number;
  /** Telegram message_id this message replies to, if any. */
  readonly replyToTelegramId?: number | undefined;
}

/** Which initiated message (if any) this message of mine answers. */
export const onUserMessage = (log: ReadonlyArray<Initiated>, message: UserMessage): LogUpdate | undefined => {
  const answer = (row: Initiated): LogUpdate => ({
    id: row.id,
    status: "answered",
    answeredAt: message.at,
    latencyMs: Math.max(0, message.at - row.sentAt),
    answerMessageId: message.messageId,
  });

  if (message.replyToTelegramId !== undefined) {
    const target = log.find((row) => row.telegramId === message.replyToTelegramId);
    if (target) {
      return target.status === "pending" || target.status === "unanswered" ? answer(target) : undefined;
    }
  }

  const latest = log
    .filter((row) => (row.status !== "paused" && row.status !== "failed") && row.sentAt <= message.at)
    .reduce<Initiated | undefined>((best, row) => (!best || row.sentAt > best.sentAt ? row : best), undefined);
  return latest?.status === "pending" ? answer(latest) : undefined;
};
