/** Local-time helpers (IANA time zones via Intl) and the daily opener plan. */

export interface LocalParts {
  /** YYYY-MM-DD */
  readonly date: string;
  readonly hour: number;
  readonly minute: number;
  /** 0 = Sunday ... 6 = Saturday */
  readonly weekday: number;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const localParts = (at: number, timeZone: string): LocalParts => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    })
      .formatToParts(new Date(at))
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS.indexOf(parts.weekday ?? "Sun"),
  };
};

/** Epoch millis of a local wall-clock time on a local date. */
export const zonedTime = (date: string, hour: number, minute: number, timeZone: string): number => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const wanted = Date.UTC(y, m - 1, d, hour, minute);
  let guess = wanted;
  // Two passes settle the offset, including across DST changes.
  for (let i = 0; i < 2; i++) {
    const p = localParts(guess, timeZone);
    const [py, pm, pd] = p.date.split("-").map(Number) as [number, number, number];
    const seen = Date.UTC(py, pm - 1, pd, p.hour, p.minute);
    guess += wanted - seen;
  }
  return guess;
};

export const addDays = (date: string, days: number): string => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

export interface OpenerWindow {
  readonly count: number;
  readonly startHour: number;
  readonly endHour: number;
  /** Minimum minutes between two openers. */
  readonly minGapMinutes: number;
}

export const DEFAULT_WINDOW: OpenerWindow = { count: 3, startHour: 8, endHour: 21, minGapMinutes: 90 };

/**
 * Random opener times for a local day: the window is split into `count` equal
 * slots and each opener falls in its own slot, padded so that two openers are
 * at least `minGapMinutes` apart.
 */
export const planOpeners = (
  date: string,
  timeZone: string,
  random: () => number,
  window: OpenerWindow = DEFAULT_WINDOW,
): Array<number> => {
  const total = (window.endHour - window.startHour) * 60;
  const slot = total / window.count;
  const pad = Math.min(window.minGapMinutes / 2, slot / 2);
  const times: Array<number> = [];
  for (let i = 0; i < window.count; i++) {
    const from = i * slot + pad;
    const span = Math.max(0, slot - 2 * pad);
    const minutes = Math.floor(window.startHour * 60 + from + random() * span);
    times.push(zonedTime(date, Math.floor(minutes / 60), minutes % 60, timeZone));
  }
  return times;
};

/** Move a time into the opener window of its local day (or the next morning). */
export const clampToWindow = (at: number, timeZone: string, window: OpenerWindow = DEFAULT_WINDOW): number => {
  const p = localParts(at, timeZone);
  if (p.hour < window.startHour) return zonedTime(p.date, window.startHour, 0, timeZone);
  if (p.hour >= window.endHour) return zonedTime(addDays(p.date, 1), window.startHour, 0, timeZone);
  return at;
};
