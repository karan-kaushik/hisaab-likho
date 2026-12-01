// India time (IST) — the single clock the app reasons in, ported from the
// Python app/clock.py. The business runs in India, so "today", the overdue /
// this-week grouping and the dates shown are all in Asia/Kolkata (+05:30, no
// DST), regardless of the device's own timezone. Timestamps are stored as epoch
// milliseconds (true instants); these helpers turn an instant into an IST day.

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000; // +05:30

/** The IST calendar parts for an instant. */
function istParts(ms: number): { year: number; month: number; day: number } {
  const shifted = new Date(ms + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(), // 0-based
    day: shifted.getUTCDate(),
  };
}

/** A stable "YYYY-MM-DD" key for the IST day an instant falls in. */
export function dayKey(ms: number): string {
  const { year, month, day } = istParts(ms);
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Today's IST day key. */
export function todayKey(now: number = Date.now()): string {
  return dayKey(now);
}

/** Start-of-day instant (00:00 IST) for the IST day an instant falls in. */
export function startOfDayIST(ms: number): number {
  const { year, month, day } = istParts(ms);
  return Date.UTC(year, month, day) - IST_OFFSET_MS;
}

/** The [start, end] instants bracketing today's IST day. */
export function todayBounds(now: number = Date.now()): { start: number; end: number } {
  const start = startOfDayIST(now);
  return { start, end: start + 24 * 60 * 60 * 1000 - 1 };
}

/** True when the instant falls on today's IST day. */
export function isToday(ms: number, now: number = Date.now()): boolean {
  return dayKey(ms) === todayKey(now);
}

/**
 * Whole IST days from today to a delivery instant: negative = overdue, 0 =
 * today, positive = days ahead. Uses day starts so partial days don't skew it.
 */
export function daysFromToday(deliveryMs: number, now: number = Date.now()): number {
  const base = startOfDayIST(now);
  const due = startOfDayIST(deliveryMs);
  return Math.round((due - base) / (24 * 60 * 60 * 1000));
}

export type PendingBucket = "overdue" | "today" | "this_week" | "later";

/**
 * Which pending group a delivery date belongs to, matching Python
 * pending_groups: overdue (date passed), today, this week (next 7 days), later
 * (further out or no date).
 */
export function pendingBucket(deliveryMs: number | null, now: number = Date.now()): PendingBucket {
  if (deliveryMs == null) return "later";
  const days = daysFromToday(deliveryMs, now);
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  if (days <= 7) return "this_week";
  return "later";
}

const DAY_MS = 24 * 60 * 60 * 1000;

export type Period = "week" | "month" | "season";

/** Monday 00:00 IST of the week an instant falls in. */
function startOfWeekIST(ms: number): number {
  const weekday = new Date(startOfDayIST(ms) + IST_OFFSET_MS).getUTCDay(); // 0 = Sunday
  const daysSinceMonday = (weekday + 6) % 7;
  return startOfDayIST(ms) - daysSinceMonday * DAY_MS;
}

/**
 * The [start, end] instants of a report period, in IST:
 *   week   — Monday to Sunday of this week
 *   month  — the 1st to the last day of this month
 *   season — the last 60 days, today included
 */
export function periodRange(period: Period, now: number = Date.now()): { start: number; end: number } {
  if (period === "week") {
    const start = startOfWeekIST(now);
    return { start, end: start + 7 * DAY_MS - 1 };
  }
  if (period === "month") {
    const { year, month } = istParts(now);
    const start = Date.UTC(year, month, 1) - IST_OFFSET_MS;
    const nextStart = Date.UTC(year, month + 1, 1) - IST_OFFSET_MS;
    return { start, end: nextStart - 1 };
  }
  return {
    start: startOfDayIST(now) - 59 * DAY_MS,
    end: todayBounds(now).end,
  };
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** A short IST date for display, e.g. "12 Dec". */
export function formatDate(ms: number | null): string {
  if (ms == null) return "No date";
  const { month, day } = istParts(ms);
  return `${day} ${MONTHS[month]}`;
}

/** A date and time in IST for the activity log, e.g. "1 Dec, 2:30 pm". */
export function formatDateTime(ms: number): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
}
