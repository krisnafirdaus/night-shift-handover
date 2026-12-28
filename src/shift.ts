const DAY = 86_400_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The instant a morning's shift ends: 07:00 in the hotel's timezone. */
export const shiftEnd = (morning: string, tz: string) => Date.parse(`${morning}T07:00:00${tz}`);

/** A morning covers everything after 07:00 the day before, up to and including 07:00. */
export function shiftWindow(morning: string, tz: string) {
  const end = shiftEnd(morning, tz);
  return { prevEnd: end - DAY, end };
}

/** A Date whose UTC fields read as hotel-local time. */
function local(at: number, tz: string) {
  const [h, m] = tz.slice(1).split(":").map(Number) as [number, number];
  return new Date(at + (tz[0] === "-" ? -1 : 1) * (h * 60 + m) * 60_000);
}

export const localDate = (at: number, tz: string) => local(at, tz).toISOString().slice(0, 10);
export const localHour = (at: number, tz: string) => local(at, tz).getUTCHours();
export const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
export const weekday = (date: string) => new Date(Date.parse(date)).getUTCDay();

/** "27 May" */
export function dayLabel(date: string) {
  const d = new Date(Date.parse(date));
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "Wed 27 May, 00:15" */
export const timeLabel = (at: number, tz: string) =>
  `${WEEKDAYS[local(at, tz).getUTCDay()]} ${dayLabel(localDate(at, tz))}, ${local(at, tz).toISOString().slice(11, 16)}`;

/** "Night of 27 to 28 May" */
export function nightLabel(morning: string) {
  const eve = addDays(morning, -1);
  const from = eve.slice(5, 7) === morning.slice(5, 7) ? String(Number(eve.slice(8))) : dayLabel(eve);
  return `Night of ${from} to ${dayLabel(morning)}`;
}
