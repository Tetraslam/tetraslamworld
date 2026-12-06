// The Rob Test: one grade a week, A to F, for the company and for the person.
// Rubric by Robert Wachen; the wording below is his.

export const ROB_TEST_URL =
  "https://app.notion.com/p/The-Rob-Test-174b06a167b28010b3ddc72a23a70bcb";

export const GRADES = ["A", "B", "C", "D", "E", "F"] as const;
export type Grade = (typeof GRADES)[number];

export const TRACKS = ["company", "personal"] as const;
export type Track = (typeof TRACKS)[number];

export const NOTE_LIMIT = 280;

export const GRADE_NAMES: Record<Grade, string> = {
  A: "absolutely crushed it",
  B: "awesome week",
  C: "great week",
  D: "solid week",
  E: "subpar week",
  F: "failure",
};

export const RUBRIC: Record<Track, Record<Grade, string>> = {
  company: {
    A: "Trajectory-changing week. Literally not the same company / a notably higher valuation after the week ends. Crazy advisor/investor, huge contract, crazy usage breakthrough, etc.",
    B: "Several step-function improvement in the business. Notable contract, key hire, end-to-end product shipped, funding, real traction",
    C: "Notably improved velocity from trailing average weeks, shipped more products, got some external-KPI wins",
    D: "Shipped something new, validated some hypotheses, but no big external-KPI change",
    E: "Mainly treading water, no large hypothesis tested or tech breakthrough",
    F: "Significant distractions, moved more backwards than forwards",
  },
  personal: {
    A: "Trajectory-changing week. Literally not the same person / notably wealthier or happier after the week ends. Life-long memory, huge accomplishment, etc.",
    B: "Several step-function improvement in character or achievements. Real progress with a friend or life goal.",
    C: "Notably improved velocity from trailing average weeks on habits, got some wins",
    D: "Shipped something new, validated some hypotheses, but no big external change",
    E: "Mainly treading water, no large hypothesis tested or breakthrough",
    F: "Significant distractions, moved more backwards than forwards",
  },
};

export type RobEntry = { grade: Grade; note: string; private: boolean };
// What visitors get: a private note arrives as null.
export type PublicRobEntry = { grade: Grade; note: string | null };
export type RobWeek<Entry = PublicRobEntry> = { week: string } & Record<
  Track,
  Entry
>;

// A week is named by its Monday, "YYYY-MM-DD". Days are plain calendar dates,
// so the arithmetic runs in UTC and never meets a daylight-saving shift.
const DAY = 86_400_000;
const parse = (day: string) => Date.parse(`${day}T00:00:00Z`);
const format = (time: number) => new Date(time).toISOString().slice(0, 10);

export function isDay(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(parse(value)) &&
    format(parse(value)) === value
  );
}

export function weekOf(day: string) {
  const time = parse(day);
  return format(time - ((new Date(time).getUTCDay() + 6) % 7) * DAY);
}

export const isWeek = (value: string) =>
  isDay(value) && weekOf(value) === value;

export const addWeeks = (week: string, count: number) =>
  format(parse(week) + count * 7 * DAY);

export const weeksBetween = (from: string, to: string) =>
  Math.round((parse(to) - parse(from)) / (7 * DAY));

// The site keeps Pacific time.
export function today(now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
  }).format(now);
}

// A week is graded once it is nearly over: from Saturday on it is the current
// week, before then the one that just ended.
export function weekToGrade(day = today()) {
  const week = weekOf(day);
  const weekend = parse(day) - parse(week) >= 5 * DAY;
  return weekend ? week : addWeeks(week, -1);
}

// The furthest week any clock on earth could be in, for servers that should
// refuse grades for weeks that haven't started.
export const latestWeekAnywhere = (now = Date.now()) =>
  weekOf(format(now + 14 * 3_600_000));

// ISO 8601 week number: the week belongs to the year of its Thursday.
export function weekNumber(week: string) {
  const thursday = new Date(parse(week) + 3 * DAY);
  const january1 = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  return Math.floor((thursday.getTime() - january1) / (7 * DAY)) + 1;
}

// "nov 30 – dec 6", with the year added on request.
export function weekRange(week: string, withYear = false) {
  const start = new Date(parse(week));
  const end = new Date(parse(week) + 6 * DAY);
  const label = (date: Date, month: boolean) =>
    date
      .toLocaleDateString("en-US", {
        month: month ? "short" : undefined,
        day: "numeric",
        timeZone: "UTC",
      })
      .toLowerCase();
  const range = `${label(start, true)} – ${label(end, start.getUTCMonth() !== end.getUTCMonth())}`;
  return withYear ? `${range}, ${end.getUTCFullYear()}` : range;
}

// The mean of the most recent graded weeks, as the nearest letter. C is
// defined against this, so it is the number to beat.
export function trailingGrade(
  weeks: Array<RobWeek<{ grade: Grade }>>,
  track: Track,
  before?: string,
  span = 8,
): Grade | null {
  const recent = weeks
    .filter((entry) => !before || entry.week < before)
    .sort((a, b) => (a.week < b.week ? 1 : -1))
    .slice(0, span);
  if (recent.length === 0) return null;
  const mean =
    recent.reduce((sum, entry) => sum + GRADES.indexOf(entry[track].grade), 0) /
    recent.length;
  return GRADES[Math.round(mean)];
}
