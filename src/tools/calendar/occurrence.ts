/**
 * The occurrence of a series that a date names, for the tools that delete or change one alone
 *
 * The user names an occurrence by the date a tool listed it at. That is not always the slot the series gives
 * it, which an EXDATE or a RECURRENCE-ID must repeat: the occurrence may have been moved, and the series may be
 * in another time zone. So the date is looked up among the occurrences the tools list, as they show them.
 */

import ICAL from 'ical.js';
import type { Logger } from 'pino';
import type { Approver } from '../../approval.js';
import { hasRange } from '../../transformers/recurrence.js';
import type { EventDTO } from '../../types/dtos.js';
import { endProblem, readDate } from './user-dates.js';
import { endAfter, expandEvents, listedOnce } from './utils.js';

const DAY_MS = 86_400_000;

export interface Occurrence {
  event: EventDTO;
  /** Its start as the user reads it: "2026-12-29 10:00", or "2026-12-29" for whole days */
  start: string;
  /** The time the series gives it, whatever time it was moved to */
  slot: ICAL.Time;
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
  if (hasRange(new ICAL.Component(ICAL.parse(series._raw)).getAllSubcomponents('vevent'))) {
    return `"${series.summary}" has a change that applies to an occurrence and all the later ones, which this tool cannot separate. Ask the user to do it in the Twake Calendar web app.`;
  }

  const read = readDate(instanceDate, series.allDay, approver);
  if (!read) return `Could not parse instanceDate: "${instanceDate}". Use natural language (e.g., "Friday", "next Tuesday") or ISO 8601 format.`;
  const [day, time] = read;
  const asked = time && !series.allDay ? `${day} ${time}` : day;

  const midnight = Date.parse(day);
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
  { startDate, endDate, allDay }: Pick<EventDTO, 'startDate' | 'endDate' | 'allDay'>,
  start: Date | undefined,
  end: Date | undefined,
  approver: Approver,
): { start?: Date; end?: Date } | string {
  const problem = end && endProblem(start ?? startDate, end, allDay, approver);
  return problem || { start, end: start && !end ? endAfter(start, +endDate - +startDate, allDay) : end };
}
