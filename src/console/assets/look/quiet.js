// Quiet hours: the setting messages.quiet, such as "22:00-07:00". notices.js holds the notices back, and tells afterwards how
// many there were.
const HOURS = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

/** Whether this moment is quiet. The clock of this computer counts. A value that AMC does not understand is never quiet. */
export function quietNow(value, date = new Date()) {
  const [, ...parts] = (HOURS.exec(value ?? "") ?? []).map(Number);
  if (parts.length === 0) return false;
  const from = parts[0] * 60 + parts[1], to = parts[2] * 60 + parts[3], now = date.getHours() * 60 + date.getMinutes();
  return from <= to ? now >= from && now < to : now >= from || now < to;
}
export const quietWords = (count) => `While it was quiet: ${count} ${count === 1 ? "thing" : "things"}.`;
