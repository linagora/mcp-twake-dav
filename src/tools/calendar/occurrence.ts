/**
 * The occurrence of a series that a date names, for the tools that delete or change one alone
 *
 * The user names an occurrence by the date a tool listed it at. That is not always the slot the series gives
 * it, which an EXDATE or a RECURRENCE-ID must repeat: the occurrence may have been moved, and the series may be
 * in another time zone. So the date is looked up among the occurrences the tools list, as they show them.
 */

import * as chrono from 'chrono-node';
import ICAL from 'ical.js';
import type { Logger } from 'pino';
import type { Approver } from '../../approval.js';
import type { EventDTO } from '../../types/dtos.js';
import { isFrench, readFrenchMoment } from './french-dates.js';
import { endAfter, expandEvents, getStartOfDay, listedOnce } from './utils.js';

const DAY_MS = 86_400_000;

export interface Occurrence {
  event: EventDTO;
  /** Its start as the user reads it: "2026-12-29 10:00", or "2026-12-29" for whole days */
  start: string;
  /** The time the series gives it, whatever time it was moved to */
  slot: ICAL.Time;
}

/**
 * The date and time an expression gives, on the user's clock: "2026-12-29 10:00", or "2026-12-29" when it gives
 * no time or for whole days. Null when it gives no date.
 *
 * Not parseMoment(): it reads the clock of this process, and does not tell a day from its noon.
 */
function readDate(expression: string, allDay: boolean, approver: Approver): string | null {
  // "today" is the user's: what their clock shows is given to both readers as a local time of this process
  const now = new Date();
  const today = approver.date(now);
  const clock = new Date(today.replace(' ', 'T'));
  const format = (day: string, time: string, timed: boolean) => (timed && !allDay ? `${day} ${time.slice(0, 5)}` : day);

  if (isFrench(expression)) {
    const from = readFrenchMoment(expression, clock, 'from');
    // a day without a time runs from its start to its end
    return from && format(approver.date(from, true), from.toTimeString(), +from === +readFrenchMoment(expression, clock, 'to')!);
  }

  const parsed = chrono.parse(expression, clock)[0]?.start;
  if (!parsed) return null;
  if (parsed.isCertain('timezoneOffset') && !allDay) return approver.date(chrono.parseDate(expression, now)!);
  const [year, month, day, hour, minute] = (['year', 'month', 'day', 'hour', 'minute'] as const).map((part) => parsed.get(part)!);
  // counted in UTC, which has every hour: the clocks may skip this one where this process is
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
  // chrono takes the nearest: "Friday", said on a Saturday, would be yesterday
  if (parsed.isCertain('weekday') && !parsed.isCertain('day') && !/\b(?:last|past|previous)\b/i.test(expression) && date.toISOString().slice(0, 10) < today.slice(0, 10)) {
    date.setUTCDate(day + 7);
  }
  const [read, time] = date.toISOString().split('T');
  return format(read, time, parsed.isCertain('hour'));
}

/**
 * Find the occurrence of a series that starts at a date
 *
 * @param series - The event as findEventByUid gives it, with its raw iCalendar
 * @param instanceDate - The date, as the user or the model wrote it
 * @param approver - Shows a date as the user reads it, in their time zone
 * @returns The occurrence, or the problem to report
 */
export function findOccurrence(series: EventDTO, instanceDate: string, approver: Approver, logger: Logger): Occurrence | string {
  // RFC 5545 lets one exception stand for an occurrence and all the later ones (RANGE=THISANDFUTURE)
  const vevents = new ICAL.Component(ICAL.parse(series._raw)).getAllSubcomponents('vevent');
  if (vevents.some((vevent) => vevent.getFirstProperty('recurrence-id')?.getFirstParameter('range'))) {
    return `"${series.summary}" has a change that applies to an occurrence and all the later ones, which this tool cannot separate. Ask the user to do it in the Twake Calendar web app.`;
  }

  const asked = readDate(instanceDate, series.allDay, approver);
  if (!asked) return `Could not parse instanceDate: "${instanceDate}". Use natural language (e.g., "Friday", "next Tuesday") or ISO 8601 format.`;

  const midnight = Date.parse(asked.slice(0, 10));
  const around = (days: number): Occurrence[] => {
    const range = { start: new Date(midnight - days * DAY_MS).toISOString(), end: new Date(midnight + days * DAY_MS).toISOString() };
    return listedOnce(expandEvents([{ url: series.url, etag: series.etag, data: series._raw }], range, logger), logger)
      .flatMap(({ event, slot }) => (slot ? [{ event, slot, start: approver.date(event.startDate, event.allDay) }] : []));
  };

  // Two days on each side hold the whole day in every time zone
  const found = around(2).filter(({ start }) => start.startsWith(asked));
  if (found.length === 1) return found[0];
  if (found.length > 1) {
    const starts = found.map(({ start }) => start).sort();
    const sameTime = starts[0] === starts[starts.length - 1];
    return `${found.length} occurrences of "${series.summary}" start on ${sameTime
      ? `${starts[0]}. Ask the user to do it in the Twake Calendar web app.`
      : `${asked}: ${starts.join(', ')}. Call again with the date and time of the right one as instanceDate.`}`;
  }

  const starts = around(366).map(({ start }) => start).sort();
  const closest = [...starts.filter((start) => start < asked).slice(-1), ...starts.filter((start) => start > asked).slice(0, 1)];
  return `No occurrence of "${series.summary}" starts ${closest.length > 0
    ? `on ${asked}. The closest: ${closest.join(', ')}. Call again with the right one as instanceDate.`
    : `within a year of ${asked}. Find its dates with get_events_in_range or search_events.`}`;
}

/**
 * The new times of an occurrence. Moved, it lasts as long as before, unless it is given another end.
 *
 * @returns The times to write, or the problem to report
 */
export function newTimes(
  { startDate, endDate, allDay }: EventDTO,
  start: Date | undefined,
  end: Date | undefined,
  approver: Approver,
): { start?: Date; end?: Date } | string {
  if (allDay) {
    start &&= getStartOfDay(start);
    end &&= getStartOfDay(end);
  }
  const from = start ?? startDate;
  if (end && end <= from) return `End date must be after start date. Start: ${approver.date(from, allDay)}, End: ${approver.date(end, allDay)}`;
  return { start, end: start && !end ? endAfter(start, +endDate - +startDate, allDay) : end };
}
