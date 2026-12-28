/**
 * MCP tool: update_event (CALW-02)
 *
 * Updates an existing calendar event by its UID. Modifies only the specified fields
 * while preserving all other properties (alarms, attendees, custom fields).
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Logger } from 'pino';
import type { CalendarService } from '../../caldav/calendar-service.js';
import { ConflictError } from '../../errors.js';
import { updateICalString, createExceptionVevent } from '../../transformers/event-builder.js';
import ICAL from 'ical.js';
import { approverFor } from '../../approval.js';
import { findOccurrence, newTimes, type Occurrence } from './occurrence.js';
import { moveSeries, type MovedSeries } from './series.js';
import { endProblem, readEventDate } from './user-dates.js';
import { defaultCalendarText } from './utils.js';
import { inclusiveEnd } from './whole-days.js';


/** True when the event is a recurring series or an occurrence of one. */
function isRecurringResource(event: { isRecurring: boolean; _raw: string }): boolean {
  return event.isRecurring || /^(RRULE|RDATE|RECURRENCE-ID)[:;]/m.test(event._raw);
}

/**
 * Register the update_event tool
 *
 * @param server - MCP server instance
 * @param calendarService - Calendar service for updating events
 * @param logger - Pino logger
 * @param defaultCalendar - Optional default calendar name from config
 */
export function registerUpdateEventTool(
  server: McpServer,
  calendarService: CalendarService,
  logger: Logger,
  defaultCalendar?: string,
  recurringWrites = true,
): void {
  server.tool(
    'update_event',
    'Update an existing calendar event by UID. Modifies only the specified fields while preserving all other properties (alarms, attendees, custom fields). For recurring events, you can modify a single occurrence by specifying instanceDate. IMPORTANT: For recurring events, ask the user "Do you want to update this occurrence only, or all events in the series?" before proceeding. Confirm with the user before proceeding. Show the user what will change and ask them to confirm before updating.',
    {
      uid: z.string().describe('The UID of the event to update. Use search_events or get_todays_schedule to find event UIDs.'),
      title: z.string().optional().describe('New event title/summary'),
      start: z.string().optional().describe('New start date/time. Supports natural language (e.g., "tomorrow at 3pm") or ISO 8601 format.'),
      end: z.string().optional().describe('New end date/time. Supports natural language or ISO 8601 format. For an all-day event, the day after its last day: 2027-01-13 for 2027-01-12 alone.'),
      description: z.string().optional().describe('New event description'),
      location: z.string().optional().describe('New event location'),
      calendar: z.string().optional().describe(
        'Calendar name to search in, or "all" (which uses the default calendar when one is configured). ' +
        defaultCalendarText(defaultCalendar) + ' A group name searches the calendars of that group.'
      ),
      instanceDate: z.string().optional().describe(
        'For recurring events only: the specific occurrence date to modify (e.g., "2026-02-05", "Tuesday"). ' +
        'When provided, only that occurrence is changed (creates exception). ' +
        'When omitted, the ENTIRE recurring series is modified: start and end are then the new times of the occurrence closest to them, and the others move as it does.'
      ),
    },
    {
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    },
    async (params) => {
      try {
        logger.debug({ params }, 'update_event called');

        // Check that at least one field to update is provided
        if (
          params.title === undefined &&
          params.start === undefined &&
          params.end === undefined &&
          params.description === undefined &&
          params.location === undefined
        ) {
          return {
            content: [
              {
                type: 'text' as const,
                text: 'No changes specified. Provide at least one field to update (title, start, end, description, location).',
              },
            ],
            isError: true,
          };
        }

        // Resolve target calendar
        // the same rule as everywhere: a name as it comes, "all" and no name as the configured default
        const resolvedCalendar = calendarService.resolveCalendarName(params.calendar ?? defaultCalendar);

        // Find event by UID
        const event = await calendarService.findEventByUid(params.uid, resolvedCalendar);
        if (!event) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `Event not found with UID: ${params.uid}${resolvedCalendar ? ` in the calendar "${resolvedCalendar}"` : ' in any calendar'}`,
              },
            ],
            isError: true,
          };
        }

        // Recurring events are out of scope when DAV_RECURRING_WRITES=false
        if (!recurringWrites && (params.instanceDate !== undefined || isRecurringResource(event))) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `Cannot modify "${event.summary}": recurring events and their occurrences are not supported by this server configuration (DAV_RECURRING_WRITES=false). Ask the user to do it in the Twake Calendar web app.`,
              },
            ],
            isError: true,
          };
        }

        const approver = approverFor(server);

        // An occurrence may be on whole days when its series is not: it is found before its new times are read
        let occurrence: Occurrence | undefined;
        if (params.instanceDate !== undefined) {
          // Validate event is recurring
          if (!event.isRecurring) {
            return {
              content: [{
                type: 'text' as const,
                text: `Cannot use instanceDate on non-recurring event. This event does not repeat.`,
              }],
              isError: true,
            };
          }
          const found = findOccurrence(event, params.instanceDate, approver, logger);
          if (typeof found === 'string') {
            return { content: [{ type: 'text' as const, text: found }], isError: true };
          }
          occurrence = found;
        }
        const { allDay, startDate: currentStart, endDate: currentEnd } = occurrence?.event ?? event;

        // Parse date updates if provided
        let newStartDate: Date | undefined;
        let newEndDate: Date | undefined;

        if (params.start !== undefined) {
          newStartDate = readEventDate(params.start, 'start', allDay, approver) ?? undefined;
          if (!newStartDate) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: `Could not parse start date: "${params.start}". Please use natural language (e.g., "tomorrow at 2pm") or ISO 8601 format.`,
                },
              ],
              isError: true,
            };
          }
        }

        if (params.end !== undefined) {
          // "Friday" is looked for from the start of the event, or from today while it goes on
          const now = new Date();
          const goesOn = currentStart < now && now < currentEnd;
          const start = newStartDate ? { date: newStartDate, expression: params.start } : { date: currentStart, goesOn };
          newEndDate = readEventDate(params.end, 'end', allDay, approver, start) ?? undefined;
          if (!newEndDate) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: `Could not parse end date: "${params.end}". Please use natural language (e.g., "tomorrow at 2pm") or ISO 8601 format.`,
                },
              ],
              isError: true,
            };
          }
        }

        // The times of an occurrence, alone or for its whole series, are checked by newTimes()
        if (!event.isRecurring) {
          // Validate: if start is updated but end is not, check that new start is not after existing end
          if (newStartDate !== undefined && newEndDate === undefined && newStartDate > inclusiveEnd(event.endDate, allDay)) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: `New start time is after the existing end time. Please also update the end time.`,
                },
              ],
              isError: true,
            };
          }

          // Validate: if end is updated, check that it is after start
          const problem = newEndDate && endProblem(newStartDate ?? event.startDate, newEndDate, allDay, approver);
          if (problem) {
            return { content: [{ type: 'text' as const, text: problem }], isError: true };
          }
        }

        // Handle single instance modification for recurring events
        if (occurrence) {
          const times = newTimes(occurrence.event, newStartDate, newEndDate, approver);
          if (typeof times === 'string') {
            return { content: [{ type: 'text' as const, text: times }], isError: true };
          }
          const startsOn = times.start && approver.date(times.start, allDay);
          const endsOn = times.end && approver.date(inclusiveEnd(times.end, allDay), allDay);

          // Create exception VEVENT (cloneAlarms defaults to true - RINST-03)
          const { title, description, location } = params;
          const updatedICalString = createExceptionVevent(
            event._raw,
            occurrence.slot,
            { title, description, location, ...times }
            // cloneAlarms: true is the default - preserves VALARMs from master
          );

          // Check for attendees and prepare warning
          let attendeeWarning = '';
          if (event.attendees.length > 0) {
            const attendeeList = event.attendees.join(', ');
            attendeeWarning = `\n\nNote: This event has attendees (${attendeeList}). The server may send update notifications.`;
          }

          const refused = await approver.gate({
            action: 'update_occurrence',
            details: [
              ['event', approver.eventLine(event)],
              ['occurrence', occurrence.start],
              ['changes', [
                params.title !== undefined ? `title → ${params.title}` : undefined,
                startsOn !== undefined ? `start → ${startsOn}` : undefined,
                endsOn !== undefined ? `end → ${endsOn}` : undefined,
                params.location !== undefined ? `location → ${params.location}` : undefined,
                params.description !== undefined ? `description → ${params.description}` : undefined,
              ].filter(Boolean).join('\n')],
              ['notified', approver.notified(event.attendees, 'update_sent')],
            ],
          });
          if (refused) return refused;
          // Update event with exception added
          await calendarService.updateEvent(event.url, updatedICalString, event.etag!);

          // Build list of changed fields for response
          const changedFields: string[] = [];
          if (params.title !== undefined) {
            changedFields.push(`title: "${params.title}"`);
          }
          if (startsOn !== undefined) {
            changedFields.push(`start: ${startsOn}`);
          }
          if (endsOn !== undefined) {
            changedFields.push(`end: ${endsOn}`);
          }
          if (params.description !== undefined) {
            changedFields.push(`description: "${params.description}"`);
          }
          if (params.location !== undefined) {
            changedFields.push(`location: "${params.location}"`);
          }

          logger.info(
            { uid: params.uid, instanceDate: occurrence.start, changes: changedFields },
            'Single occurrence modified (exception created)'
          );

          return {
            content: [{
              type: 'text' as const,
              text: `Occurrence modified: ${occurrence.event.summary} on ${occurrence.start}\nChanges: ${changedFields.join(', ')}\n\nOnly this occurrence was updated; the rest of the series is unchanged.${attendeeWarning}`,
            }],
          };
        }

        // RRULE safety check: store original RRULE if event is recurring
        let originalRrule: string | undefined;
        if (event.isRecurring) {
          originalRrule = event.recurrenceRule;
        }

        // Build UpdateEventInput object
        const changes: {
          title?: string;
          start?: Date;
          end?: Date;
          description?: string;
          location?: string;
        } = {};

        if (params.title !== undefined) {
          changes.title = params.title;
        }
        // those of a series are written by moveSeries()
        if (newStartDate !== undefined && !event.isRecurring) {
          changes.start = newStartDate;
        }
        if (newEndDate !== undefined && !event.isRecurring) {
          changes.end = newEndDate;
        }
        if (params.description !== undefined) {
          changes.description = params.description;
        }
        if (params.location !== undefined) {
          changes.location = params.location;
        }

        let startsOn = newStartDate && approver.date(newStartDate, allDay);
        let endsOn = newEndDate && approver.date(inclusiveEnd(newEndDate, allDay), allDay);

        // The times of a series move together: what changes is told by its first occurrence, as the tools list it
        let moved: MovedSeries = { event };
        if (event.isRecurring && (newStartDate || newEndDate)) {
          const series = moveSeries(event, newStartDate, newEndDate, approver, logger);
          if (typeof series === 'string') {
            return { content: [{ type: 'text' as const, text: series }], isError: true };
          }
          moved = series;
          const { startDate, endDate } = moved.event;
          startsOn = +startDate === +event.startDate ? undefined : approver.date(startDate, allDay);
          endsOn = +endDate === +event.endDate ? undefined : approver.date(inclusiveEnd(endDate, allDay), allDay);
          if (moved.event === event && Object.keys(changes).length === 0) {
            return {
              content: [{
                type: 'text' as const,
                text: `The occurrences of "${event.summary}" already have these times: nothing was changed. To start it later, delete its first occurrences, each with delete_event and its instanceDate.`,
              }],
              isError: true,
            };
          }
        }

        // Apply parse-modify-serialize on _raw
        const updatedICalString = updateICalString(moved.event._raw, changes);

        // RRULE verification: if event was recurring, verify RRULE is preserved
        if (event.isRecurring) {
          const jCalData = ICAL.parse(updatedICalString);
          const comp = new ICAL.Component(jCalData);
          const vevent = comp.getFirstSubcomponent('vevent');

          if (!vevent) {
            throw new Error('VEVENT component missing after update. This is a bug -- please report it.');
          }

          const rruleProp = vevent.getFirstProperty('rrule');
          if (!rruleProp) {
            throw new Error('RRULE was lost during update. This is a bug -- please report it.');
          }
        }

        // Check for attendees and prepare warning
        let attendeeWarning = '';
        if (event.attendees.length > 0) {
          const attendeeList = event.attendees.join(', ');
          attendeeWarning = `\n\nNote: This event has attendees (${attendeeList}). The server may send update notifications to all attendees.`;
        }

        const refused = await approver.gate({
          action: 'update_event',
          details: [
            ['event', approver.eventLine(event)],
            ['changes', [
              params.title !== undefined ? `title → ${params.title}` : undefined,
              startsOn !== undefined ? `start → ${startsOn}` : undefined,
              endsOn !== undefined ? `end → ${endsOn}` : undefined,
              moved.timeZone !== undefined ? `time zone → ${moved.timeZone}` : undefined,
              params.location !== undefined ? `location → ${params.location}` : undefined,
              params.description !== undefined ? `description → ${params.description}` : undefined,
            ].filter(Boolean).join('\n')],
            ['recurrence', moved.event.recurrenceRule],
            ['notified', approver.notified(event.attendees, 'update_sent')],
          ],
        });
        if (refused) return refused;
        // Update event using etag for optimistic concurrency
        await calendarService.updateEvent(event.url, updatedICalString, event.etag!);

        // Build list of changed fields for response
        const changedFields: string[] = [];
        if (params.title !== undefined) {
          changedFields.push(`title: "${params.title}"`);
        }
        if (startsOn !== undefined) {
          changedFields.push(`start: ${startsOn}`);
        }
        if (endsOn !== undefined) {
          changedFields.push(`end: ${endsOn}`);
        }
        if (moved.timeZone !== undefined) {
          changedFields.push(`time zone: ${moved.timeZone}`);
        }
        if (moved.rule !== undefined) {
          changedFields.push(`recurrence: ${moved.rule}`);
        }
        if (params.description !== undefined) {
          changedFields.push(`description: "${params.description}"`);
        }
        if (params.location !== undefined) {
          changedFields.push(`location: "${params.location}"`);
        }

        const itsFirst = startsOn || endsOn ? ': these are the times of its first occurrence' : '';
        const wholeSeries = moved.event === event ? '' : `\n\nThe whole series was updated${itsFirst}.`;
        const responseText = `Event updated successfully: ${event.summary}\nChanges: ${changedFields.join(', ')}${wholeSeries}${attendeeWarning}`;

        logger.info({ uid: params.uid, url: event.url }, 'Event updated successfully');

        return {
          content: [
            {
              type: 'text' as const,
              text: responseText,
            },
          ],
        };
      } catch (err) {
        // Handle ConflictError specifically
        if (err instanceof ConflictError) {
          logger.warn({ uid: params.uid }, 'Conflict during update');
          return {
            content: [
              {
                type: 'text' as const,
                text: err.message,
              },
            ],
            isError: true,
          };
        }

        // Handle all other errors
        logger.error({ err }, 'Error in update_event');
        return {
          content: [
            {
              type: 'text' as const,
              text: `Error: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );
}
