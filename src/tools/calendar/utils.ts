/**
 * Shared calendar query utilities
 *
 * Purpose: Provides date parsing, event formatting, filtering, and recurrence expansion
 * utilities used by all Phase 4 calendar MCP tools.
 *
 * Key capabilities:
 * - Natural language date parsing (chrono-node)
 * - Event formatting for LLM-optimized output
 * - Keyword and attendee search filtering
 * - Recurrence expansion integration with Phase 2 transformers
 */

import ICAL from 'ical.js';
import { z } from 'zod';
import type { Logger } from 'pino';
import type { DAVCalendarObject } from 'tsdav';
import type { CalendarService, TimeRange } from '../../caldav/calendar-service.js';
import { CALENDAR_GROUPS, isAllCalendars, isCalendarGroup } from '../../caldav/access.js';
import type { EventDTO, FreeBusyPeriod } from '../../types/dtos.js';
import { addReadWarning, hasPartialRead } from '../../caldav/dav-fetch.js';
import { readEventDetails, transformCalendarObject, type EventDetails } from '../../transformers/event.js';
import { expandRecurringEvent, restoreUtc, slotOf } from '../../transformers/recurrence.js';
import { readEnglish } from './english-dates.js';
import { isFrench, readFrenchDays, readFrenchMoment } from './french-dates.js';
import { inclusiveEnd } from './whole-days.js';

/**
 * Get start of day (00:00:00.000) for a given date
 *
 * @param date - Date to get start of day for
 * @returns Date set to 00:00:00.000
 */
export function getStartOfDay(date: Date): Date {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

/**
 * Get end of day (23:59:59.999) for a given date
 *
 * @param date - Date to get end of day for
 * @returns Date set to 23:59:59.999
 */
export function getEndOfDay(date: Date): Date {
  const result = new Date(date);
  result.setHours(23, 59, 59, 999);
  return result;
}

/**
 * Parse natural language date expression into TimeRange
 *
 * Uses chrono-node to parse expressions like:
 * - "tomorrow", "next week", "this Friday"
 * - "January 15 to January 20"
 * - "today", "this week"
 *
 * @param expression - Natural language date expression
 * @returns TimeRange with ISO 8601 start/end, or null if parsing fails
 */
/**
 * Whole periods ("next week", "this month", "la semaine prochaine"...). chrono-node reads
 * them as a single day ("next week" = today + 7 days), so they are handled first.
 * Weeks run Monday to Sunday.
 */
function parsePeriod(expression: string, now: Date): { start: Date; end: Date } | null {
  const e = expression.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
  // "next 7 days", "the next 2 weeks", "les 10 prochains jours": today and the N-1 days after (chrono
  // would read "next 7 days" as the single day in 7 days).
  const ahead =
    /^(?:the )?(?:next|coming|upcoming) (\d{1,3}) (day|days|week|weeks)$/.exec(e) ??
    /^(?:(?:dans )?les )?(\d{1,3}) (?:prochains|prochaines) (jours|semaines)$/.exec(e);
  if (ahead) {
    const n = Number(ahead[1]) * (/^(week|semaine)/.test(ahead[2]) ? 7 : 1);
    if (n > 0) {
      const start = getStartOfDay(now);
      const last = new Date(start);
      last.setDate(start.getDate() + n - 1);
      return { start, end: getEndOfDay(last) };
    }
  }
  const patterns: [RegExp, 'week' | 'month' | 'weekend', number][] = [
    [/^(this|current) week$|^(cette|la) semaine( en cours)?$/, 'week', 0],
    [/^next week$|^(la )?semaine prochaine$/, 'week', 1],
    [/^(last|previous) week$|^(la )?semaine (derniere|passee)$/, 'week', -1],
    [/^(this|current) month$|^ce mois((-| )?ci)?$|^(le )?mois en cours$/, 'month', 0],
    [/^next month$|^(le )?mois prochain$/, 'month', 1],
    [/^(last|previous) month$|^(le )?mois (dernier|precedent)$/, 'month', -1],
    [/^(this )?weekend$|^ce (week-end|weekend)$/, 'weekend', 0],
    [/^next weekend$|^(le )?(week-end|weekend) prochain$/, 'weekend', 1],
  ];
  for (const [re, unit, offset] of patterns) {
    if (!re.test(e)) continue;
    const today = getStartOfDay(now);
    if (unit === 'month') {
      const start = new Date(today.getFullYear(), today.getMonth() + offset, 1);
      const end = getEndOfDay(new Date(today.getFullYear(), today.getMonth() + offset + 1, 0));
      return { start, end };
    }
    const monday = new Date(today);
    monday.setDate(today.getDate() - ((today.getDay() + 6) % 7) + 7 * offset);
    if (unit === 'week') {
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      return { start: monday, end: getEndOfDay(sunday) };
    }
    // weekend: Saturday-Sunday of that week; "this weekend" on a Sunday is today's weekend
    const saturday = new Date(monday);
    saturday.setDate(monday.getDate() + 5);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return { start: saturday, end: getEndOfDay(sunday) };
  }
  return null;
}

export function parseNaturalDateRange(expression: string, now: Date = new Date()): TimeRange | null {
  const period = parsePeriod(expression, now);
  if (period) return { start: period.start.toISOString(), end: period.end.toISOString() };

  if (isFrench(expression)) {
    const days = readFrenchDays(expression, now);
    return days && { start: getStartOfDay(days.start).toISOString(), end: getEndOfDay(days.end).toISOString() };
  }

  // Parse with chrono-node (forwardDate: true for future bias, explicit reference date)
  const results = readEnglish(expression, now, { forwardDate: true });

  // Return null if chrono couldn't parse the expression
  if (results.length === 0) {
    return null;
  }

  // Get first parse result
  const result = results[0];

  // Determine start and end dates
  let startDate: Date;
  let endDate: Date;

  if (result.end) {
    // Range expression (e.g., "January 15 to January 20")
    startDate = getStartOfDay(result.start.date());
    endDate = getEndOfDay(result.end.date());
  } else {
    // Single date expression (e.g., "tomorrow") - expand to full day
    startDate = getStartOfDay(result.start.date());
    endDate = getEndOfDay(result.start.date());
  }

  // Return as TimeRange with ISO 8601 strings
  return {
    start: startDate.toISOString(),
    end: endDate.toISOString(),
  };
}

/**
 * The date and time an expression gives, in French, in English or in ISO 8601, or null if it gives none.
 * A French one may be a side of a period: "demain" is then the start or the end of the day, not its noon.
 *
 * @throws When its day and its month may be the other way round: see readEnglish()
 */
export function parseMoment(expression: string, now: Date = new Date(), side?: 'from' | 'to'): Date | null {
  if (isFrench(expression)) return readFrenchMoment(expression, now, side);
  const date = readEnglish(expression, now)[0]?.start.date() ?? new Date(expression);
  return isNaN(date.getTime()) ? null : date;
}

/**
 * Format event time as human-readable string
 *
 * Example: "Mon Jan 30, 2:00 PM - 3:00 PM (Europe/Paris)"
 *
 * @param event - EventDTO with startDate, endDate, timezone
 * @param userTimezone - Optional user timezone for display (e.g., "Europe/Paris")
 * @returns Formatted time string
 */
/**
 * Dates of an all-day span: "Thu, Nov 5" or "Thu, Nov 5 – Sun, Nov 8" (end is exclusive).
 * All-day dates are local midnights, so they are formatted in the process time zone.
 */
export function formatAllDaySpan(start: Date, endExclusive: Date): string {
  const fmt = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const last = inclusiveEnd(endExclusive, true);
  return last.getTime() <= start.getTime() ? fmt(start) : `${fmt(start)} – ${fmt(last)}`;
}

export function formatEventTime(event: EventDTO, userTimezone?: string): string {
  if (event.allDay) return `${formatAllDaySpan(event.startDate, event.endDate)} (all day)`;

  // Use user timezone if provided, otherwise use system default
  const displayTimezone = userTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone;

  const options: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: displayTimezone,
  };

  const startStr = event.startDate.toLocaleString('en-US', options);
  const endTime = event.endDate.toLocaleString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: displayTimezone,
  });

  // Show the display timezone in parentheses
  const timezoneStr = ` (${displayTimezone})`;

  return `${startStr} - ${endTime}${timezoneStr}`;
}

// A list of events is bounded by its number of events: 100 events of 200 attendees would be 925 000 characters.
const MAX_ATTENDEES_SHOWN = 10;

function omittedAttendees(total: number): string {
  return total > MAX_ATTENDEES_SHOWN ? `, and ${total - MAX_ATTENDEES_SHOWN} more not shown (${total} in total, all_attendees with a small limit lists them)` : '';
}

// The most characters of a description a list shows, as a reader counts them: 100 events add 50 000 at most.
const DESCRIPTION_CHARS = 500;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * The lines of a description under its event: indented, a run of blank lines read as one, and, unless
 * whole, cut after DESCRIPTION_CHARS characters with what remains and where to read it.
 */
function descriptionLines(description: string, whole: boolean): string[] {
  const text = description.trim().replace(/\r\n?/g, '\n').replace(/\n[ \t]*(\n[ \t]*)+\n/g, '\n\n');
  const chars = Array.from(GRAPHEMES.segment(text), ({ segment }) => segment);
  const cut = !whole && chars.length > DESCRIPTION_CHARS;
  const shown = cut ? `${chars.slice(0, DESCRIPTION_CHARS).join('').trimEnd()}…` : text;
  const lines = shown.split('\n').map((line) => (line.trim() ? `    ${line}` : ''));
  if (cut) lines.push(`    [${chars.length - DESCRIPTION_CHARS} more characters: get_event gives the whole description]`);
  return ['  Description:', ...lines];
}

/**
 * Format event as concise multi-line text for LLM consumption
 *
 * Example:
 * Team Standup
 *   Mon Jan 30, 9:00 AM - 9:30 AM (Europe/Paris)
 *   at Conference Room A
 *   Organizer: Pierre Dupont <pierre@example.com>
 *   Attendees: Pierre Dupont, Marie Martin
 *   Repeats: FREQ=WEEKLY;BYDAY=MO
 *   Description:
 *     What each of us did last week
 *
 * @param event - EventDTO to format
 * @param userTimezone - Optional user timezone for display (e.g., "Europe/Paris")
 * @param options - allAttendees: every attendee instead of the first ones; wholeDescription: the description uncut
 * @returns Multi-line formatted event string
 */
export function formatEvent(
  event: EventDTO,
  userTimezone?: string,
  { allAttendees = false, wholeDescription = false }: { allAttendees?: boolean; wholeDescription?: boolean } = {},
): string {
  const shownAttendees = allAttendees ? Infinity : MAX_ATTENDEES_SHOWN;
  const omitted = (total: number) => (allAttendees ? '' : omittedAttendees(total));
  const lines: string[] = [];

  // Line 1: Summary (with status indicator if cancelled)
  if (event.status === 'CANCELLED') {
    lines.push(`${event.summary} [CANCELLED]`);
  } else if (event.status === 'TENTATIVE') {
    lines.push(`${event.summary} [TENTATIVE]`);
  } else {
    lines.push(event.summary);
  }

  // Line 2: UID (needed for update_event/delete_event)
  lines.push(`  UID: ${event.uid}`);

  // Line 3: Status (if not confirmed/undefined)
  if (event.status && event.status !== 'CONFIRMED') {
    lines.push(`  Status: ${event.status}`);
  }

  // Line 3: Time (indented)
  lines.push(`  ${formatEventTime(event, userTimezone)}`);

  // Line 4: Location (if present, indented)
  if (event.location) {
    lines.push(`  at ${event.location}`);
  }

  // Who organizes it: its name and address, or the one it has
  if (event.organizer) {
    const { name, email } = event.organizer;
    lines.push(`  Organizer: ${email && name !== email ? `${name} <${email}>` : name}`);
  }

  // Line 5: Attendees with participation status (if present, indented)
  if (event.attendeeDetails && event.attendeeDetails.length > 0) {
    const attendeesList = event.attendeeDetails
      .slice(0, shownAttendees)
      .map((a) => {
        // Format partstat for display (e.g., NEEDS-ACTION -> needs-action)
        const status = a.partstat.toLowerCase().replace(/-/g, '-');
        // Include email for easy contact (format: Name <email> (status))
        return `${a.name} <${a.email}> (${status})`;
      })
      .join(', ');
    lines.push(`  Attendees: ${attendeesList}${omitted(event.attendeeDetails.length)}`);
  } else if (event.attendees.length > 0) {
    // Fallback to simple attendee list if no details available
    lines.push(`  Attendees: ${event.attendees.slice(0, shownAttendees).join(', ')}${omitted(event.attendees.length)}`);
  }

  // The rule of the series, on each of its occurrences
  if (event.recurrenceRule) {
    lines.push(`  Repeats: ${event.recurrenceRule.replace(/^RRULE:/i, '')}`);
  }

  if (event.categories?.length) {
    lines.push(`  Categories: ${event.categories.join(', ')}`);
  }

  if (event.link) {
    lines.push(`  Link: ${event.link}`);
  }

  // Last, as it spans several lines
  if (event.description?.trim()) {
    lines.push(...descriptionLines(event.description, wholeDescription));
  }

  return lines.join('\n');
}

/**
 * Search events by keyword (case-insensitive)
 *
 * Matches against summary and description fields.
 *
 * @param events - Array of EventDTOs to search
 * @param keyword - Search keyword
 * @returns Filtered array of matching events
 */
export function searchEventsByKeyword(found: FoundEvent[], keyword: string): FoundEvent[] {
  const lowerKeyword = keyword.toLowerCase();

  // a cancellation passes: it only removes the copies of its own slot, after the filters
  return found.filter((entry) => {
    if (entry.cancelled) return true;
    const { event } = entry;
    const summaryMatch = event.summary.toLowerCase().includes(lowerKeyword);
    const descriptionMatch = event.description?.toLowerCase().includes(lowerKeyword) ?? false;
    return summaryMatch || descriptionMatch;
  });
}

/**
 * Search events by attendee name (case-insensitive partial match)
 *
 * @param events - Array of EventDTOs to search
 * @param name - Attendee name to search for
 * @returns Filtered array of events with matching attendee
 */
export function searchEventsByAttendee(found: FoundEvent[], name: string): FoundEvent[] {
  const lowerName = name.toLowerCase();

  return found.filter((entry) => {
    if (entry.cancelled) return true;
    return entry.event.attendees.some((attendee) =>
      attendee.toLowerCase().includes(lowerName)
    );
  });
}

// shortcut: a series above this in one range is cut with a warning, raise it if a real calendar needs it
const MAX_OCCURRENCES_PER_SERIES = 10_000;

/**
 * Get events with recurrence expansion
 *
 * Transforms raw DAVCalendarObject array into EventDTOs, expanding recurring events
 * into individual occurrences within the specified time range.
 *
 * Process:
 * 1. Transform each DAVCalendarObject to EventDTO using Phase 2 transformer
 * 2. For recurring events: parse _raw iCalendar and expand with Phase 2 recurrence expander
 * 3. For non-recurring events: filter by time range
 * 4. Keep one entry per event, when several calendars hold the same one
 * 5. Sort by startDate, then UID and URL so that pages stay stable
 *
 * @param rawEvents - Array of DAVCalendarObject from CalendarService
 * @param timeRange - ISO 8601 time range for filtering/expansion
 * @param logger - Pino logger for error/debug output
 * @param options - earliestOnly: the caller only uses the earliest events, so a series cut after its first occurrences loses nothing
 * @returns Sorted array of EventDTOs
 */
export function getEventsWithRecurrenceExpansion(
  rawEvents: DAVCalendarObject[],
  timeRange: TimeRange,
  logger: Logger,
  options: { earliestOnly?: boolean } = {},
): EventDTO[] {
  // deduplicate before sorting: the first copy must be the first calendar of the server's list, not
  // the one whose URL sorts first
  return sortEvents(deduplicateEvents(expandEvents(rawEvents, timeRange, logger, options), logger));
}

/**
 * Expand the series, keeping each event with the identity the deduplication uses (the caller sorts)
 *
 * For the tools that filter before showing anything (a search, a busy period): keeping one copy
 * before the filter would drop an event whose other copy is the one that matches. The caller sorts
 * the result, after deduplicating, so that the copy kept is the first calendar of the server.
 */
export function expandEvents(
  rawEvents: DAVCalendarObject[],
  timeRange: TimeRange,
  logger: Logger,
  options: { earliestOnly?: boolean } = {},
): FoundEvent[] {
  const startDate = new Date(timeRange.start);
  const endDate = new Date(timeRange.end);
  // each event with the identity the deduplication uses: the UID and the slot the series gives it,
  // which two calendars sharing the event agree on, and which tells two occurrences of a series apart
  // even when one was moved onto the other's time. Kept together so that a new push cannot break them.
  const found: FoundEvent[] = [];

  for (const rawEvent of rawEvents) {
    // Transform to EventDTO
    const eventDTO = transformCalendarObject(rawEvent, logger);
    if (!eventDTO) {
      // Transformation failed (logged by transformer)
      addReadWarning(`The event ${rawEvent.url.split('/').pop()} could not be read.`);
      continue;
    }

    // Skip cancelled events (both recurring and non-recurring)
    if (eventDTO.status === 'CANCELLED') {
      logger.debug({ uid: eventDTO.uid, summary: eventDTO.summary }, 'Skipping cancelled event');
      // an occurrence stored alone and cancelled: another calendar's copy of the series must not list it
      const recurrenceId = eventDTO.isRecurring ? undefined : recurrenceIdOf(eventDTO._raw);
      if (recurrenceId) found.push({ key: `${eventDTO.uid}|${recurrenceId}`, cancelled: true });
      continue;
    }

    // Handle recurring events
    if (eventDTO.isRecurring) {
      try {
        // Parse _raw iCalendar to get VEVENT component
        const jCalData = ICAL.parse(eventDTO._raw);
        const comp = new ICAL.Component(jCalData);
        const vevent = comp.getFirstSubcomponent('vevent');

        if (!vevent) {
          logger.warn({ uid: eventDTO.uid }, 'Recurring event missing VEVENT component');
          continue;
        }

        // Collect all VEVENT exceptions (those with RECURRENCE-ID), by the key of the slot they replace: malformed
        // data may hold several for one slot, and the last one counts
        // This handles cancelled instances (STATUS=CANCELLED) that use RECURRENCE-ID instead of EXDATE
        const exceptions = new Map<string, ICAL.Component>();
        for (const exception of comp.getAllSubcomponents('vevent')) {
          if (!exception.hasProperty('recurrence-id')) continue;
          restoreUtc(exception, vevent);
          exceptions.set(`${eventDTO.uid}|${slotOf(exception, vevent).toJSDate().toISOString()}`, exception);
        }

        // Create ICAL.Event with explicit exceptions
        const icalEvent = new ICAL.Event(vevent, { exceptions: [...exceptions.values()] });

        // The slots this copy excluded: another calendar's copy of the series must not list them
        for (const exdate of vevent.getAllProperties('exdate')) {
          for (const value of exdate.getValues() as ICAL.Time[]) {
            found.push({ key: `${eventDTO.uid}|${value.toJSDate().toISOString()}`, cancelled: true });
          }
        }

        // Calculate event duration for occurrence generation
        const duration = eventDTO.endDate.getTime() - eventDTO.startDate.getTime();

        // Expand recurring event with time range boundaries. Occurrences that started before
        // the range but are still running inside it count too (multi-day all-day markers,
        // a meeting already started at the range start).
        const { occurrences: expanded, ruleError } = expandRecurringEvent(vevent, {
          maxOccurrences: MAX_OCCURRENCES_PER_SERIES + 1,
          maxDate: endDate,
          startDate: new Date(startDate.getTime() - duration),
        });
        if (ruleError) {
          logger.error({ err: ruleError, uid: eventDTO.uid }, 'Failed to follow the rule of a series');
          if (eventDTO.startDate < endDate) {
            addReadWarning(`The rule of the series "${eventDTO.summary}" (${eventDTO.uid}) could not be followed: the occurrences it gives after the start are not listed. Please ask the user to change it in the Twake Calendar web app.`);
          }
        }
        const occurrences = expanded.slice(0, MAX_OCCURRENCES_PER_SERIES);
        if (expanded.length > MAX_OCCURRENCES_PER_SERIES && !options.earliestOnly) {
          addReadWarning(`The series ${eventDTO.uid} has more than ${MAX_OCCURRENCES_PER_SERIES} occurrences in this range, and the later ones are not listed.`);
        }
        const overlaps = (start: Date, end: Date) => (end > startDate || start >= startDate) && start < endDate;
        // the exceptions this range lists through the occurrence they belong to
        const listed = new Set<ICAL.Component>();

        // Create EventDTO for each occurrence (preserving original fields, updating dates)
        for (const occurrenceTime of occurrences) {
          const occurrenceDate = occurrenceTime.toJSDate();
          // Match this occurrence with the exception that may replace or cancel it. The ICAL.Time of
          // the expansion is already in the frame of the series (UTC, TZID, or floating and dated for
          // an all-day one), and rebuilding it from its Date lands on another hour around a
          // daylight-saving change.
          const details = icalEvent.getOccurrenceDetails(occurrenceTime);

          // If this occurrence has an exception, check if it's cancelled
          if (details.item !== icalEvent) {
            // This occurrence has a RECURRENCE-ID exception
            const exceptionVevent = details.item.component;
            const exceptionStatus = exceptionVevent.getFirstPropertyValue('status');
            if (exceptionStatus && String(exceptionStatus).toUpperCase() === 'CANCELLED') {
              // Skip cancelled instances
              logger.debug(
                { uid: eventDTO.uid, date: occurrenceDate.toISOString() },
                'Skipping cancelled recurring instance (RECURRENCE-ID + STATUS=CANCELLED)'
              );
              continue;
            }

            // For non-cancelled exceptions, use the exception's dates and summary
            const exceptionEvent = details.item;
            if (!overlaps(details.startDate.toJSDate(), details.endDate.toJSDate())) continue;
            listed.add(exceptionVevent);
            found.push({
              key: `${eventDTO.uid}|${occurrenceDate.toISOString()}`,
              slot: occurrenceTime,
              exception: true,
              event: {
                ...eventDTO,
                summary: exceptionEvent.summary || eventDTO.summary,
                description: exceptionEvent.description || eventDTO.description,
                location: exceptionEvent.location || eventDTO.location,
                ...exceptionDetails(exceptionVevent, eventDTO),
                startDate: details.startDate.toJSDate(),
                endDate: details.endDate.toJSDate(),
                allDay: details.startDate.isDate,
                status: exceptionStatus ? String(exceptionStatus).toUpperCase() : eventDTO.status,
              },
            });
          } else {
            // Normal occurrence (no exception)
            const occurrenceEnd = endAfter(occurrenceDate, duration, eventDTO.allDay);
            if (!overlaps(occurrenceDate, occurrenceEnd)) continue;

            found.push({
              key: `${eventDTO.uid}|${occurrenceDate.toISOString()}`,
              slot: occurrenceTime,
              event: {
                ...eventDTO,
                startDate: occurrenceDate,
                endDate: occurrenceEnd,
                // Keep other fields (summary, location, attendees, etc.) from original
              },
            });
          }
        }

        // An occurrence moved into this range: the series gives it another slot, often another day, so
        // the expansion above never generated it here, and the exception holding it was never looked at.
        // Only the exceptions the loop above did not list are added, whatever their slot. The others,
        // cancelled or moved out of the range, leave a cancellation of their slot: a copy of the series on
        // another calendar that lacks the exception must not list the occurrence there.
        for (const [key, exception] of exceptions) {
          if (listed.has(exception)) continue;
          const status = exception.getFirstPropertyValue('status');
          if (status && String(status).toUpperCase() === 'CANCELLED') {
            found.push({ key, cancelled: true });
            continue;
          }
          const moved = new ICAL.Event(exception);
          const start = moved.startDate.toJSDate();
          const end = moved.endDate.toJSDate();
          if (!overlaps(start, end)) {
            found.push({ key, cancelled: true });
            continue;
          }
          // keyed by its slot, the RECURRENCE-ID, like the exceptions of the loop above: a copy of the
          // series on another calendar that lacks this exception collapses with it, and this one wins
          found.push({
            key,
            slot: slotOf(exception, vevent),
            exception: true,
            event: {
              ...eventDTO,
              summary: moved.summary || eventDTO.summary,
              description: moved.description || eventDTO.description,
              location: moved.location || eventDTO.location,
              ...exceptionDetails(exception, eventDTO),
              startDate: start,
              endDate: end,
              allDay: moved.startDate.isDate,
              status: status ? String(status).toUpperCase() : eventDTO.status,
            },
          });
        }
      } catch (err) {
        logger.error(
          { err, uid: eventDTO.uid },
          'Failed to expand recurring event'
        );
        // Skip this recurring event if expansion fails, and say so
        addReadWarning(`The recurring event ${eventDTO.uid} could not be expanded.`);
      }
    } else {
      // Non-recurring event: include if it overlaps the time range (a multi-day event started earlier counts)
      if ((eventDTO.endDate > startDate || eventDTO.startDate >= startDate) && eventDTO.startDate < endDate) {
        // an event stored alone with a RECURRENCE-ID is one occurrence of a series: its slot, not its
        // (possibly moved) start, is what identifies it
        const recurrenceId = recurrenceIdOf(eventDTO._raw);
        found.push({ key: `${eventDTO.uid}|${recurrenceId ?? eventDTO.startDate.toISOString()}`, event: eventDTO, ...(recurrenceId ? { exception: true } : {}) });
      } else {
        // moved out of the range: another calendar's copy of the series must not list it at its slot
        const recurrenceId = recurrenceIdOf(eventDTO._raw);
        if (recurrenceId) found.push({ key: `${eventDTO.uid}|${recurrenceId}`, cancelled: true });
      }
    }
  }

  return found;
}

/** The end of an event that lasts so many milliseconds from its start */
export function endAfter(start: Date, duration: number, allDay: boolean): Date {
  if (!allDay) return new Date(start.getTime() + duration);
  // calendar days, so a span crossing a DST change still ends at midnight
  const end = new Date(start.getTime());
  end.setDate(end.getDate() + Math.round(duration / 86400000));
  return end;
}

/**
 * The organizer, categories and link of an exception of a series: its own when it gives them, the series' otherwise,
 * as for its summary, description and location
 */
function exceptionDetails(exception: ICAL.Component, series: EventDTO): EventDetails {
  const own = readEventDetails(exception);
  return {
    organizer: own.organizer ?? series.organizer,
    categories: own.categories.length > 0 ? own.categories : series.categories,
    link: own.link ?? series.link,
  };
}

/** Sort by start, then UID and URL, so that pages stay stable */
export function sortEvents(events: EventDTO[]): EventDTO[] {
  return events.sort((a, b) =>
    a.startDate.getTime() - b.startDate.getTime()
    || a.uid.localeCompare(b.uid)
    || a.url.localeCompare(b.url)
  );
}

/**
 * The RECURRENCE-ID of an event that carries one, as an instant
 *
 * Read with ical.js, like the slots of a series: a file writes `20261111T100000Z`, the expansion
 * gives `2026-11-11T10:00:00.000Z`, and the two must meet.
 */
function recurrenceIdOf(ics: string | undefined): string | undefined {
  // the property is rare: a substring test keeps most events out of a second parse
  if (ics === undefined || !ics.includes('RECURRENCE-ID')) return undefined;
  try {
    const component = ICAL.parse(ics);
    const vevent = new ICAL.Component(component).getFirstSubcomponent('vevent');
    const value = vevent?.getFirstPropertyValue('recurrence-id') as ICAL.Time | null | undefined;
    return value?.toJSDate().toISOString();
  } catch {
    return undefined;
  }
}

/**
 * An event with the identity the deduplication uses, or the cancellation of an occurrence
 *
 * A cancellation is what a copy says of an occurrence it excluded (EXDATE), cancelled or moved out of the
 * range (a RECURRENCE-ID exception): it wins over a plain copy of that slot, like an exception, and is
 * never listed.
 */
export type FoundEvent =
  | {
    /** the UID and the slot the series gives the occurrence, which two copies agree on */
    key: string;
    /** that slot, for an occurrence of a series: what a RECURRENCE-ID or an EXDATE names it by */
    slot?: ICAL.Time;
    event: EventDTO;
    /** this occurrence was replaced by a RECURRENCE-ID exception: its version wins over a plain copy */
    exception?: boolean;
    cancelled?: undefined;
  }
  | { key: string; cancelled: true; event?: undefined; exception?: undefined };

/**
 * One event per UID, even when several calendars hold it
 *
 * An account often sees the same event more than once: an invitation accepted and copied into the
 * user's own calendar, a team meeting shown on every member's calendar, the same event shared twice.
 * They carry the same UID (RFC 5545: unique per event), so they are one event. The first copy in the
 * server's calendar order is the one kept: the copies may disagree on the attendees, and none of them
 * is more right than another without a rule the user chose.
 *
 * @param found - the events, each with its key, in the order the expansion pushed them
 * @param logger - Pino logger
 * @returns every event once, an occurrence at a time
 */
export function deduplicateEvents(found: FoundEvent[], logger: Logger): EventDTO[] {
  return listedOnce(found, logger).map(({ event }) => event);
}

/** What deduplicateEvents keeps, each event still with its key and its slot */
export function listedOnce(found: FoundEvent[], logger: Logger): Exclude<FoundEvent, { cancelled: true }>[] {
  const unique = new Map<string, FoundEvent>();
  for (const entry of found) {
    const seen = unique.get(entry.key);
    if (!seen) {
      unique.set(entry.key, entry);
      continue;
    }
    // an occurrence replaced or cancelled by an exception is the current version of it: it wins over a
    // plain copy; between two changed copies, the first calendar of the server's list wins
    if ((entry.exception || entry.cancelled) && !(seen.exception || seen.cancelled)) {
      unique.set(entry.key, entry);
      logger.debug({ key: entry.key, url: entry.event?.url }, entry.cancelled
        ? 'Dropping an occurrence another calendar cancelled'
        : 'Keeping the exception of an event another calendar lists');
      continue;
    }
    logger.debug({ key: entry.key, url: entry.event?.url }, 'Skipping an event another calendar already lists');
  }
  // the cancellations have done their work: they are not events
  return [...unique.values()].filter((entry) => !entry.cancelled);
}

export const DEFAULT_EVENT_LIMIT = 50;
export const MAX_EVENT_LIMIT = 100;
export const MAX_WINDOW_DAYS = 92;
const MAX_CURSOR_SKIP = 10_000;

/** Where the next page starts: the start of its first event, and how many events at that exact start were already returned. */
export interface EventCursor {
  start: string;
  skip: number;
}

export const paginationParams = {
  limit: z.number().int().min(1).max(MAX_EVENT_LIMIT).optional().describe(
    `Maximum number of events to return (default ${DEFAULT_EVENT_LIMIT}, maximum ${MAX_EVENT_LIMIT}).`
  ),
  cursor: z.object({
    start: z.string().datetime({ offset: true }),
    skip: z.number().int().min(0).max(MAX_CURSOR_SKIP),
  }).optional().describe('The value of nextCursor in the previous response. Repeat the same dates and filters with it.'),
  // A model may repeat the name it read in the response: the schema would drop it and page 1 would come back.
  nextCursor: z.never({ error: 'Pass the value of nextCursor as the cursor parameter.' }).optional().describe('Not a parameter: pass the value of nextCursor as cursor.'),
  all_attendees: z.boolean().optional().describe('List every attendee of each event, instead of the first 10. An answer can then reach hundreds of thousands of characters: use it with a small limit.'),
};

/**
 * Check a window against the maximum, so that a wide range is an instruction to page rather than a huge download.
 *
 * @returns The problem to report, or null if the window is acceptable
 */
export function checkWindow(timeRange: TimeRange, cursor?: EventCursor): string | null {
  const start = Date.parse(timeRange.start);
  const end = Date.parse(timeRange.end);
  // In calendar days: 92 of them hold 92 days and one hour across the change to winter time.
  if (end - start > MAX_WINDOW_DAYS * 86_400_000 + 3_600_000) {
    return `The date range is longer than ${MAX_WINDOW_DAYS} days. Ask for ${MAX_WINDOW_DAYS} days at most, then for the following days in another call.`;
  }
  // No lower bound: an event running at the start of the range starts before it.
  if (cursor && Date.parse(cursor.start) >= end) {
    return 'The cursor is after the end of the date range. Repeat the dates of the call that returned it, or call again without the cursor.';
  }
  return null;
}

/** The query window of a page: earlier events of the range were returned by earlier pages. */
export function pageWindow(timeRange: TimeRange, cursor?: EventCursor): TimeRange {
  const start = Math.max(Date.parse(timeRange.start), cursor ? Date.parse(cursor.start) : -Infinity);
  // One second earlier: sabre leaves out an event of no duration that starts exactly at the
  // start of a time-range. What comes back before the range or the cursor is filtered here.
  return { start: new Date(start - 1000).toISOString(), end: timeRange.end };
}

/**
 * Cut sorted events into one page.
 *
 * The server also returns events that started before the cursor and are still
 * running: earlier pages returned them, so they are dropped here.
 *
 * @returns The page, the cursor of the next one, and how many events remain after this page
 */
export function paginateEvents(
  events: EventDTO[],
  limit: number = DEFAULT_EVENT_LIMIT,
  cursor?: EventCursor,
): { page: EventDTO[]; nextCursor: EventCursor | null; more: number } {
  const from = cursor ? Date.parse(cursor.start) : -Infinity;
  const skip = cursor?.skip ?? 0;
  // At least one event was left at this start when the cursor was made: the calendar changed.
  if (skip > 0 && skip >= events.filter((event) => event.startDate.getTime() === from).length) {
    addReadWarning('The cursor skips more events than start at its date: the calendar changed since the previous page, so some events may be missing.');
  }
  const remaining = events
    .filter((event) => event.startDate.getTime() >= from)
    .filter((event, index) => !(index < skip && event.startDate.getTime() === from));

  const page = remaining.slice(0, limit);
  const more = remaining.length - page.length;
  const next = remaining[limit];
  if (!next) return { page, nextCursor: null, more };

  const nextStart = next.startDate.getTime();
  const alreadyReturned = page.filter((event) => event.startDate.getTime() === nextStart).length;
  return {
    page,
    nextCursor: {
      start: next.startDate.toISOString(),
      skip: alreadyReturned + (nextStart === from ? skip : 0),
    },
    more,
  };
}

/** The last lines of a page: the model must never read a page as the whole result. */
export function formatPageFooter(nextCursor: EventCursor | null, more: number): string {
  return nextCursor
    ? `\n\n${more} more event${more === 1 ? '' : 's'} remain${more === 1 ? 's' : ''}. To continue, call again with the same dates and pass this value as cursor:\nnextCursor: ${JSON.stringify(nextCursor)}`
    : `\n\n${formatRangeEnd()}`;
}

/** What ends a range. Next to a warning, it must not say that nothing remains. */
export function formatRangeEnd(): string {
  return hasPartialRead() ? 'End of this page. See the warning below: events may be missing.' : 'No more events in this range.';
}

/**
 * Resolve which calendar(s) to query based on the calendar parameter and default setting
 *
 * Resolution order:
 * 1. calendarParam provided and != "all" -> fetch from that calendar, or the calendars of that group
 * 2. calendarParam absent or "all" + defaultCalendar set -> fetch from the default calendar, or
 *    from every calendar when it is "all"
 * 3. calendarParam absent or "all" + no default -> fetch from the user's main calendar, as the
 *    server names it, or from every calendar when it names none
 *
 * With DAV_CALENDARS=mine, "every calendar" and the group "mine" mean the user's own calendars, a main
 * calendar that is not one of them is passed over, and a calendar or a group of others is refused.
 *
 * @param calendarService - Calendar service instance
 * @param calendarParam - Optional calendar name from tool parameter
 * @param defaultCalendar - Optional default calendar name from config
 * @param timeRange - Time range for the query
 * @returns Array of DAVCalendarObject from resolved calendar(s)
 */
export async function resolveCalendarEvents(
  calendarService: CalendarService,
  calendarParam: string | undefined,
  defaultCalendar: string | undefined,
  timeRange: TimeRange,
): Promise<DAVCalendarObject[]> {
  // "all", or nothing, means the configured default calendar when there is one: the model sends "all"
  // on its own, and a user who configured a default did not ask for every calendar (issue #4)
  const wanted = calendarParam?.trim() || undefined;
  const configured = defaultCalendar?.trim() || undefined;
  const target = !wanted || isAllCalendars(wanted) ? configured : wanted;
  if (!target) {
    // no default configured: the user's main calendar, when the server names one, not their colleagues' too
    const main = await calendarService.readableMainCalendar();
    return main ? calendarService.fetchEventsFrom([main], timeRange) : calendarService.fetchAllEvents(timeRange);
  }
  // DAV_DEFAULT_CALENDAR=all
  if (isAllCalendars(target)) return calendarService.fetchAllEvents(timeRange);
  // A group of access rights rather than one name: "mine", "writable", "read-only". A calendar that
  // actually carries one of those names keeps it.
  const access = isCalendarGroup(target) ? CALENDAR_GROUPS[target.toLowerCase()] : undefined;
  if (access && !(await calendarService.hasCalendarNamed(target))) return calendarService.fetchEventsByAccess(access, timeRange);
  return calendarService.fetchEventsByCalendarName(target, timeRange);
}

/**
 * Description of the `calendar` parameter, shared by the query tools
 *
 * @param defaultCalendar - DAV_DEFAULT_CALENDAR, when the user configured one
 * @param ownCalendarsOnly - DAV_CALENDARS=mine: the query reads only the user's calendars, and no group
 * @returns the description shown to the model
 */
export function calendarParamDescription(defaultCalendar: string | undefined, ownCalendarsOnly: boolean): string {
  if (ownCalendarsOnly) {
    // "mine" is every calendar such a server reads
    const yours = isAllCalendars(defaultCalendar) || defaultCalendar?.trim().toLowerCase() === 'mine'
      ? 'Defaults to all your calendars.'
      : defaultCalendar
        ? defaultCalendarText(defaultCalendar)
        : 'Defaults to your main calendar, as the server names it; to all your calendars when it names none.';
    return 'One of your calendars, by name. "all" means the default calendar. ' + yours;
  }
  const groups =
    'Also "mine" (the calendars you own), "writable" (every calendar you may write to, your own included), ' +
    '"shared-write" (somebody else\'s calendars shared with write access) or "read-only" (where you may only read). ' +
    '"all" means the default calendar. For every calendar, ask "writable" and "read-only"; ' +
    'a server that does not publish access rights answers a name or "all" only: there, name the calendars one by one. ';
  // without a configured default, the user's main calendar, as the server names it (see resolveCalendarEvents)
  const fallback = isAllCalendars(defaultCalendar)
    ? 'Defaults to every calendar.'
    : defaultCalendar
      ? defaultCalendarText(defaultCalendar)
      : 'Defaults to your main calendar, as the server names it; to every calendar when it names none.';
  return 'Calendar name to search in. ' + groups + fallback;
}

/**
 * How a query tool points to its calendar parameter: the groups only where a query may read them
 *
 * @param ownCalendarsOnly - DAV_CALENDARS=mine
 */
export function calendarFilterText(ownCalendarsOnly: boolean): string {
  return `Optionally filter by calendar name${ownCalendarsOnly ? '' : ' or group'} (see the calendar parameter).`;
}

/**
 * How a tool describes the calendar its configuration gives by default
 *
 * @param defaultCalendar - DAV_DEFAULT_CALENDAR, when the user configured one
 * @returns the sentence shown to the model
 */
export function defaultCalendarText(defaultCalendar?: string): string {
  if (!defaultCalendar) return 'Defaults to all calendars.';
  // a group names several calendars: say so, rather than "Defaults to \"mine\""
  return isCalendarGroup(defaultCalendar)
    ? `Defaults to the calendars of the group "${defaultCalendar.trim()}".`
    : `Defaults to "${defaultCalendar}".`;
}

/**
 * Merge overlapping busy periods into non-overlapping intervals
 *
 * Sorts periods by start time, then merges any that overlap or are adjacent.
 * All merged periods get type 'BUSY'.
 *
 * @param periods - Array of FreeBusyPeriod to merge
 * @returns Merged array with no overlapping periods
 */
export function mergeBusyPeriods(periods: FreeBusyPeriod[]): FreeBusyPeriod[] {
  if (periods.length === 0) {
    return [];
  }

  // Sort by start time ascending
  const sorted = [...periods].sort(
    (a, b) => a.start.getTime() - b.start.getTime()
  );

  const merged: FreeBusyPeriod[] = [{ ...sorted[0], type: 'BUSY' }];

  for (let i = 1; i < sorted.length; i++) {
    const current = sorted[i];
    const lastMerged = merged[merged.length - 1];

    if (lastMerged.end >= current.start) {
      // Overlapping or adjacent: extend end to max
      lastMerged.end = new Date(
        Math.max(lastMerged.end.getTime(), current.end.getTime())
      );
    } else {
      // No overlap: push as new period
      merged.push({ ...current, type: 'BUSY' });
    }
  }

  return merged;
}

/**
 * Compute busy periods from a list of events
 *
 * Parses each event's raw iCalendar data to check the TRANSP property.
 * Events with TRANSP=TRANSPARENT are skipped (they don't block time).
 * Remaining events are converted to FreeBusyPeriod and merged.
 *
 * @param events - Array of EventDTO with _raw iCalendar data
 * @param logger - Logger for debug/error output
 * @returns Merged array of busy periods
 */
export function computeBusyPeriods(
  events: EventDTO[],
  logger: Logger,
  options: { allDayBusy?: boolean } = {},
): FreeBusyPeriod[] {
  const periods: FreeBusyPeriod[] = [];

  for (const event of events) {
    // All-day events (holidays, trade shows, custody days…) are markers: not busy time unless asked
    if (event.allDay && !options.allDayBusy) {
      logger.debug({ uid: event.uid }, 'Skipping all-day event for busy period');
      continue;
    }
    try {
      const jcalData = ICAL.parse(event._raw);
      const comp = new ICAL.Component(jcalData);
      const vevent = comp.getFirstSubcomponent('vevent');

      if (!vevent) {
        continue;
      }

      // Skip cancelled events — they don't block time
      if (event.status === 'CANCELLED') {
        logger.debug({ uid: event.uid }, 'Skipping CANCELLED event for busy period');
        continue;
      }

      // Check transparency: TRANSPARENT events don't block time
      const transp = vevent.getFirstPropertyValue('transp');
      if (transp && String(transp).toUpperCase() === 'TRANSPARENT') {
        logger.debug({ uid: event.uid }, 'Skipping TRANSPARENT event');
        continue;
      }

      periods.push({
        start: event.startDate,
        end: event.endDate,
        type: 'BUSY',
      });
    } catch (err) {
      logger.debug({ err, uid: event.uid }, 'Failed to parse event for busy period computation');
    }
  }

  return mergeBusyPeriods(periods);
}
