import { describe, expect, it } from "vitest";
import { onInitiatedSent, onUserMessage, type Initiated } from "../src/domain/replyLog.ts";

const t = (min: number) => Date.UTC(2026, 11, 10, 8) + min * 60_000;

describe("reply logging", () => {
  it("the first message after an opener answers it, with latency", () => {
    const log: Initiated[] = [{ id: "a", telegramId: 10, sentAt: t(0), status: "pending" }];
    expect(onUserMessage(log, { messageId: 5, at: t(7) })).toEqual({
      id: "a",
      status: "answered",
      answeredAt: t(7),
      latencyMs: 7 * 60_000,
      answerMessageId: 5,
    });
  });

  it("later messages do not answer it again", () => {
    const log: Initiated[] = [{ id: "a", telegramId: 10, sentAt: t(0), status: "answered" }];
    expect(onUserMessage(log, { messageId: 6, at: t(9) })).toBeUndefined();
  });

  it("marks pending openers unanswered when the next one goes out", () => {
    const log: Initiated[] = [
      { id: "a", telegramId: 10, sentAt: t(0), status: "pending" },
      { id: "b", telegramId: 11, sentAt: t(-60), status: "answered" },
    ];
    expect(onInitiatedSent(log)).toEqual([{ id: "a", status: "unanswered" }]);
  });

  it("only the latest opener can be answered without a reply-to", () => {
    const log: Initiated[] = [
      { id: "a", telegramId: 10, sentAt: t(0), status: "unanswered" },
      { id: "b", telegramId: 11, sentAt: t(200), status: "pending" },
    ];
    expect(onUserMessage(log, { messageId: 7, at: t(210) })?.id).toBe("b");
  });

  it("a reply-to an older opener links to that opener, even if it was unanswered", () => {
    const log: Initiated[] = [
      { id: "a", telegramId: 10, sentAt: t(0), status: "unanswered" },
      { id: "b", telegramId: 11, sentAt: t(200), status: "pending" },
    ];
    const update = onUserMessage(log, { messageId: 8, at: t(230), replyToTelegramId: 10 });
    expect(update).toMatchObject({ id: "a", status: "answered", latencyMs: 230 * 60_000 });
  });

  it("a reply-to a chat message (not an opener) falls back to the latest opener", () => {
    const log: Initiated[] = [{ id: "a", telegramId: 10, sentAt: t(0), status: "pending" }];
    expect(onUserMessage(log, { messageId: 9, at: t(3), replyToTelegramId: 999 })?.id).toBe("a");
  });

  it("paused and failed openers are never answered", () => {
    const log: Initiated[] = [
      { id: "a", telegramId: 10, sentAt: t(0), status: "pending" },
      { id: "p", telegramId: null, sentAt: t(100), status: "paused" },
    ];
    expect(onUserMessage(log, { messageId: 1, at: t(120) })?.id).toBe("a");
    expect(onUserMessage([{ id: "f", telegramId: null, sentAt: t(0), status: "failed" }], { messageId: 1, at: t(1) })).toBeUndefined();
  });

  it("ignores openers sent after the message", () => {
    const log: Initiated[] = [{ id: "a", telegramId: 10, sentAt: t(10), status: "pending" }];
    expect(onUserMessage(log, { messageId: 1, at: t(5) })).toBeUndefined();
  });
});
