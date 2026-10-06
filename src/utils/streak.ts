import { AppError } from "./errors.js";
export function dateKey(date: Date, timeZone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
    return ["year", "month", "day"].map(key => parts.find(p => p.type === key)!.value).join("-");
  } catch { throw new AppError("Choose a valid time zone.", 400, "INVALID_TIME_ZONE"); }
}
export function currentStreak(completions: Date[], timeZone: string, now = new Date()) {
  const days = new Set(completions.filter(date => date <= now).map(date => dateKey(date, timeZone)));
  let day = new Date(`${dateKey(now, timeZone)}T00:00:00Z`);
  if (!days.has(day.toISOString().slice(0, 10))) day.setUTCDate(day.getUTCDate() - 1);
  let count = 0;
  while (days.has(day.toISOString().slice(0, 10))) { count++; day.setUTCDate(day.getUTCDate() - 1); }
  return count;
}
