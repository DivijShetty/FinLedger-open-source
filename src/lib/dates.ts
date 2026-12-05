export const APP_TIMEZONE = "Asia/Kolkata";

/** Common IANA zones offered as suggestions; any valid IANA name is accepted. */
export const COMMON_TIMEZONES = [
  "Asia/Kolkata",
  "Asia/Dubai",
  "Asia/Karachi",
  "Asia/Dhaka",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Australia/Sydney",
  "Pacific/Auckland",
  "UTC",
];

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Offset of `timeZone` from UTC at instant `at`, in minutes (IST = +330). */
function zoneOffsetMinutes(timeZone: string, at: Date): number {
  const name =
    new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/**
 * A local wall-clock date (YYYY-MM-DD) and time (HH:mm) in `timeZone` as a UTC
 * ISO instant. The offset is looked up again at the resolved instant so times
 * near a DST transition resolve to the correct side.
 */
export function zonedToISO(date: string, time: string, timeZone = APP_TIMEZONE): string {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const guess = Date.UTC(y ?? 0, (mo ?? 1) - 1, d ?? 1, h ?? 0, mi ?? 0);
  const first = guess - zoneOffsetMinutes(timeZone, new Date(guess)) * 60_000;
  const settled = guess - zoneOffsetMinutes(timeZone, new Date(first)) * 60_000;
  return new Date(settled).toISOString();
}

/** Calendar date and wall-clock time of an instant in `timeZone`. */
export function zonedParts(
  value: string | Date,
  timeZone = APP_TIMEZONE,
): {
  date: string;
  time: string;
} {
  const at = typeof value === "string" ? new Date(value) : value;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
  };
}

/** Today's date in `timeZone` as YYYY-MM-DD. */
export function todayISO(now: Date = new Date(), timeZone = APP_TIMEZONE): string {
  return zonedParts(now, timeZone).date;
}

/** Current wall-clock time in `timeZone` as HH:mm. */
export function nowTime(now: Date = new Date(), timeZone = APP_TIMEZONE): string {
  return zonedParts(now, timeZone).time;
}

/** Format a YYYY-MM-DD date or ISO timestamp as DD/MM/YYYY in `timeZone`. */
export function formatDate(value: string, timeZone = APP_TIMEZONE): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split("-");
    return `${d}/${m}/${y}`;
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(new Date(value));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")}`;
}

/** Format the time of an ISO timestamp in `timeZone`, e.g. "3:45 pm". */
export function formatTime(value: string, timeZone = APP_TIMEZONE): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(new Date(value))
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function formatDateTime(value: string, timeZone = APP_TIMEZONE): string {
  return `${formatDate(value, timeZone)}, ${formatTime(value, timeZone)}`;
}

/** Start (inclusive), end (exclusive) and label of the calendar month containing `now`. */
export function monthRange(
  now: Date = new Date(),
  timeZone = APP_TIMEZONE,
): {
  start: string;
  end: string;
  label: string;
} {
  const { date } = zonedParts(now, timeZone);
  const [ys, ms] = date.split("-");
  const y = Number(ys ?? 0);
  const m = Number(ms ?? 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return {
    start: zonedToISO(`${y}-${pad(m)}-01`, "00:00", timeZone),
    end: zonedToISO(`${ny}-${pad(nm)}-01`, "00:00", timeZone),
    label: new Intl.DateTimeFormat("en-IN", { timeZone, month: "long", year: "numeric" }).format(
      now,
    ),
  };
}

export type ActivityPeriod = "this-month" | "last-month" | "last-3-months" | "this-year";

export const ACTIVITY_PERIODS: { value: ActivityPeriod; label: string }[] = [
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "last-3-months", label: "Last 3 months" },
  { value: "this-year", label: "This year" },
];

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Calendar month arithmetic: year/month pair `offset` months away from (y, m). */
export function shiftMonth(y: number, m: number, offset: number): { y: number; m: number } {
  const index = y * 12 + (m - 1) + offset;
  return { y: Math.floor(index / 12), m: (index % 12) + 1 };
}

/** "YYYY-MM" month arithmetic: the month `offset` months away. */
export function shiftMonthISO(monthISO: string, offset: number): string {
  const [ys, ms] = monthISO.split("-").map(Number);
  const { y, m } = shiftMonth(ys ?? 1970, ms ?? 1, offset);
  return `${y}-${pad2(m)}`;
}

/** The current calendar month in `timeZone` as "YYYY-MM". */
export function currentMonthISO(now: Date = new Date(), timeZone = APP_TIMEZONE): string {
  return zonedParts(now, timeZone).date.slice(0, 7);
}

/** Long label for a "YYYY-MM" month, e.g. "September 2026". */
export function formatMonth(monthISO: string, timeZone = APP_TIMEZONE): string {
  const [y, m] = monthISO.split("-").map(Number);
  return monthLabel(y ?? 1970, m ?? 1, timeZone);
}

function monthLabel(y: number, m: number, timeZone: string): string {
  // The 15th keeps the label inside the intended month for every UTC offset.
  return new Intl.DateTimeFormat("en-IN", { timeZone, month: "long", year: "numeric" }).format(
    new Date(Date.UTC(y, m - 1, 15, 12)),
  );
}

/**
 * Start (inclusive) and end (exclusive) instants for a dashboard period, in the
 * user's timezone. Months are calendar months, not 30-day windows.
 */
export function periodRange(
  period: ActivityPeriod,
  now: Date = new Date(),
  timeZone = APP_TIMEZONE,
): { start: string; end: string; label: string } {
  const { date } = zonedParts(now, timeZone);
  const [ys, ms] = date.split("-");
  const y = Number(ys ?? 0);
  const m = Number(ms ?? 1);
  const monthStart = (yy: number, mm: number) => {
    const next = shiftMonth(yy, mm, 1);
    return {
      start: zonedToISO(`${yy}-${pad2(mm)}-01`, "00:00", timeZone),
      end: zonedToISO(`${next.y}-${pad2(next.m)}-01`, "00:00", timeZone),
    };
  };
  switch (period) {
    case "this-month":
      return { ...monthStart(y, m), label: monthLabel(y, m, timeZone) };
    case "last-month": {
      const prev = shiftMonth(y, m, -1);
      return { ...monthStart(prev.y, prev.m), label: monthLabel(prev.y, prev.m, timeZone) };
    }
    case "last-3-months": {
      const from = shiftMonth(y, m, -2);
      const next = shiftMonth(y, m, 1);
      return {
        start: zonedToISO(`${from.y}-${pad2(from.m)}-01`, "00:00", timeZone),
        end: zonedToISO(`${next.y}-${pad2(next.m)}-01`, "00:00", timeZone),
        label: "Last 3 months",
      };
    }
    case "this-year":
      return {
        start: zonedToISO(`${y}-01-01`, "00:00", timeZone),
        end: zonedToISO(`${y + 1}-01-01`, "00:00", timeZone),
        label: `This year (${y})`,
      };
  }
}
