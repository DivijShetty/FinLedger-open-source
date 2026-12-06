export const APP_TIMEZONE = "Asia/Kolkata";

export type DateFormat = "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD" | "DD MMM YYYY";
export type TimeFormat = "12h" | "24h";

export const DEFAULT_DATE_FORMAT: DateFormat = "DD/MM/YYYY";
export const DEFAULT_TIME_FORMAT: TimeFormat = "12h";

export const DATE_FORMATS: { value: DateFormat; label: string }[] = [
  { value: "DD/MM/YYYY", label: "DD/MM/YYYY (03/12/2026)" },
  { value: "MM/DD/YYYY", label: "MM/DD/YYYY (12/03/2026)" },
  { value: "YYYY-MM-DD", label: "YYYY-MM-DD (2026-12-03)" },
  { value: "DD MMM YYYY", label: "DD MMM YYYY (03 Dec 2026)" },
];

export const TIME_FORMATS: { value: TimeFormat; label: string }[] = [
  { value: "12h", label: "12-hour (3:45 pm)" },
  { value: "24h", label: "24-hour (15:45)" },
];

export function isDateFormat(value: unknown): value is DateFormat {
  return DATE_FORMATS.some((f) => f.value === value);
}

export function isTimeFormat(value: unknown): value is TimeFormat {
  return value === "12h" || value === "24h";
}

let activeDateFormat: DateFormat = DEFAULT_DATE_FORMAT;
let activeTimeFormat: TimeFormat = DEFAULT_TIME_FORMAT;

/** Apply the user's saved display preferences to every subsequent format call. */
export function setDisplayPreferences(prefs: {
  dateFormat?: DateFormat;
  timeFormat?: TimeFormat;
}): void {
  if (prefs.dateFormat) activeDateFormat = prefs.dateFormat;
  if (prefs.timeFormat) activeTimeFormat = prefs.timeFormat;
}

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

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

/** Format a YYYY-MM-DD date or ISO timestamp in `timeZone` using `format`. */
export function formatDate(
  value: string,
  timeZone = APP_TIMEZONE,
  format: DateFormat = activeDateFormat,
): string {
  let y: string;
  let m: string;
  let d: string;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    [y = "", m = "", d = ""] = value.split("-");
  } else {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(value));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    y = get("year");
    m = get("month");
    d = get("day");
  }
  switch (format) {
    case "MM/DD/YYYY":
      return `${m}/${d}/${y}`;
    case "YYYY-MM-DD":
      return `${y}-${m}-${d}`;
    case "DD MMM YYYY":
      return `${d} ${SHORT_MONTHS[Number(m) - 1] ?? m} ${y}`;
    default:
      return `${d}/${m}/${y}`;
  }
}

/** Format the time of an ISO timestamp in `timeZone`, e.g. "3:45 pm" or "15:45". */
export function formatTime(
  value: string,
  timeZone = APP_TIMEZONE,
  format: TimeFormat = activeTimeFormat,
): string {
  if (format === "24h") {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(value));
  }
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

/** Two-digit zero padding for month and day parts. */
export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Add whole days to a "YYYY-MM-DD" calendar date (UTC arithmetic, no timezone shift). */
export function addDaysISO(date: string, days = 1): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10);
}

/** Whole days between two "YYYY-MM-DD" dates (`to` minus `from`). */
export function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000);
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
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return {
    start: zonedToISO(`${y}-${pad2(m)}-01`, "00:00", timeZone),
    end: zonedToISO(`${ny}-${pad2(nm)}-01`, "00:00", timeZone),
    label: new Intl.DateTimeFormat("en-IN", { timeZone, month: "long", year: "numeric" }).format(
      now,
    ),
  };
}

export type ActivityPeriod = "this-month" | "last-month" | "last-3-months" | "this-year";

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
