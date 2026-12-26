/**
 * The dates the user names for an event or for an occurrence of a series
 */

import type { Approver } from '../../approval.js';
import { readEnglish } from './english-dates.js';
import { isFrench, readFrenchMoment } from './french-dates.js';
import { parseMoment } from './utils.js';
import { nextDay } from './whole-days.js';

/**
 * The day an expression gives, and its time if it gives one: ["2026-12-29", "10:00"]. Null when it gives no date.
 *
 * With an offset, they are what the clock of the user shows then. For whole days, the offset does not count.
 *
 * Not parseMoment(): it reads the clock of this process, and does not tell a day from its noon.
 */
export function readDate(expression: string, allDay: boolean, approver: Approver): [day: string, time?: string] | null {
  // "today" is the user's: what their clock shows is given to both readers as a local time of this process
  const now = new Date();
  const today = approver.date(now);
  const clock = new Date(today.replace(' ', 'T'));

  if (isFrench(expression)) {
    const from = readFrenchMoment(expression, clock, 'from');
    if (!from) return null;
    // a day without a time runs from its start to its end
    const timed = +from === +readFrenchMoment(expression, clock, 'to')!;
    return [approver.date(from, true), timed ? from.toTimeString().slice(0, 5) : undefined];
  }

  const parsed = readEnglish(expression, clock)[0]?.start;
  if (!parsed) return null;
  if (parsed.isCertain('timezoneOffset') && !allDay) {
    const [day, time] = approver.date(readEnglish(expression, now)[0].start.date()).split(' ');
    return [day, time];
  }
  const [year, month, day, hour, minute] = (['year', 'month', 'day', 'hour', 'minute'] as const).map((part) => parsed.get(part)!);
  // counted in UTC, which has every hour: the clocks may skip this one where this process is
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
  // chrono takes the nearest: "Friday", said on a Saturday, would be yesterday
  if (parsed.isCertain('weekday') && !parsed.isCertain('day') && !/\b(?:last|past|previous)\b/i.test(expression) && date.toISOString().slice(0, 10) < today.slice(0, 10)) {
    date.setUTCDate(day + 7);
  }
  const [read, time] = date.toISOString().split('T');
  return [read, parsed.isCertain('hour') ? time.slice(0, 5) : undefined];
}

/**
 * The start or the end an expression gives an event, for whole days the day at its midnight here. Null when it gives none.
 *
 * Whole days end on the day after the last one, as in iCalendar. An end with a time, "2027-01-12T23:59", is on the last.
 */
export function readEventDate(expression: string, side: 'start' | 'end', allDay: boolean, approver: Approver): Date | null {
  if (!allDay) return parseMoment(expression);
  const read = readDate(expression, true, approver);
  if (!read) return null;
  const [day, time = '00:00'] = read;
  const midnight = new Date(`${day}T00:00`);
  return side === 'end' && time !== '00:00' ? nextDay(midnight) : midnight;
}

/** The problem to report when an event does not end after it starts */
export function endProblem(start: Date, end: Date, allDay: boolean, approver: Approver): string | undefined {
  if (end > start) return undefined;
  const [from, to] = [start, end].map((date) => approver.date(date, allDay));
  const wholeDays = allDay ? `. For whole days, the end is the day after the last one: ${approver.date(nextDay(start), true)} for ${from} alone` : '';
  return `End date must be after start date. Start: ${from}, End: ${to}${wholeDays}`;
}
