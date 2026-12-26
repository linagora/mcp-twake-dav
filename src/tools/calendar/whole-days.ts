/**
 * Whole days as iCalendar counts them: an event ends on the day after its last one.
 *
 * A day is its midnight here, and the next one is not always 24 hours later: the clocks change.
 */

/** The day after one */
export function nextDay(day: Date): Date {
  const next = new Date(day.getTime());
  next.setDate(next.getDate() + 1);
  return next;
}

/** The end of an event as the tools show it: the last of its days when they are whole, not the day after */
export function inclusiveEnd(end: Date, allDay: boolean): Date {
  if (!allDay) return end;
  const last = new Date(end.getTime());
  last.setDate(last.getDate() - 1);
  return last;
}
