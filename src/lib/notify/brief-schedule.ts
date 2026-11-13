/** Personal brief times offered in Notifications & alerts: every half hour, 5:00 a.m. to 9:00 p.m. Edmonton. */
export const BRIEF_TIMES: string[] = Array.from({ length: 33 }, (_, i) => {
  const minutes = 5 * 60 + i * 30;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
});

const clock = new Intl.DateTimeFormat("en-CA", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });

/** "07:30" → "7:30 am" (a wall-clock label, not an instant). */
export function formatClock(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return clock.format(Date.UTC(2000, 0, 1, h, m)).replace(/\./g, "");
}

/** Weekday bitmask: bit n = weekday n, 0 = Sunday (as Date#getUTCDay). Listed Monday first, as people read a week. */
export const WEEKDAYS = [
  { bit: 1, short: "Mon", long: "Monday" },
  { bit: 2, short: "Tue", long: "Tuesday" },
  { bit: 3, short: "Wed", long: "Wednesday" },
  { bit: 4, short: "Thu", long: "Thursday" },
  { bit: 5, short: "Fri", long: "Friday" },
  { bit: 6, short: "Sat", long: "Saturday" },
  { bit: 0, short: "Sun", long: "Sunday" },
] as const;
export const EVERY_DAY = 127;
export const MON_TO_FRI = 62;

export const sendsOn = (mask: number, weekday: number) => (mask & (1 << weekday)) !== 0;

export function weekdaysMask(days: readonly number[]) {
  return days.reduce((m, d) => (Number.isInteger(d) && d >= 0 && d <= 6 ? m | (1 << d) : m), 0);
}

/** "Every day", "Weekdays", "Weekends", or "Mon, Wed, Fri". */
export function weekdaysLabel(mask: number) {
  if (mask === EVERY_DAY) return "Every day";
  if (mask === MON_TO_FRI) return "Weekdays";
  if (mask === 65) return "Weekends";
  return WEEKDAYS.filter((d) => sendsOn(mask, d.bit))
    .map((d) => d.short)
    .join(", ");
}

/** e.g. "Weekdays at 7:30 am" */
export function briefScheduleLabel(u: { digestTime: string | null; briefWeekdays: number }, defaultTime: string) {
  return `${weekdaysLabel(u.briefWeekdays)} at ${formatClock(u.digestTime ?? defaultTime)}`;
}
