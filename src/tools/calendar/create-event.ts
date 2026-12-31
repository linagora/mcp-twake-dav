/**
 * MCP tool: create_event (CALW-01)
 *
 * Creates a new calendar event with natural language date parsing support.
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Logger } from 'pino';
import type { CalendarService } from '../../caldav/calendar-service.js';
import { ConflictError } from '../../errors.js';
import { buildICalString } from '../../transformers/event-builder.js';
import { approverFor } from '../../approval.js';
import { endProblem, readEventDate } from './user-dates.js';
import { readRule } from './user-rule.js';
import { defaultCalendarText } from './utils.js';
import { nextDay } from './whole-days.js';
import { isAllCalendars, isCalendarGroup } from '../../caldav/access.js';

/**
 * Register the create_event tool
 *
 * @param server - MCP server instance
 * @param calendarService - Calendar service for creating events
 * @param logger - Pino logger
 * @param defaultCalendar - Optional default calendar name from config
 */
export function registerCreateEventTool(
  server: McpServer,
  calendarService: CalendarService,
  logger: Logger,
  defaultCalendar?: string,
  userTimezone?: string,
  organizer?: { email: string; name?: string },
): void {
  server.tool(
    'create_event',
    'Create a new calendar event. Supports natural language dates (e.g., \'tomorrow at 2pm\', \'next Monday\'). ' +
    'IMPORTANT: invite only the people the request names, as each of them receives an invitation email sent by the calendar server on behalf of the organizer. ' +
    'When it names nobody, create the event without attendees: do not ask who to invite. ' +
    'Resolve names to email addresses with search_contacts and never guess an address. ' +
    'Do not ask the user to confirm: they are shown the exact event (title, time, location, attendees) and approve it before it is created.',
    {
      title: z.string().describe('Event title/summary'),
      start: z.string().describe('Start date/time. Supports natural language (e.g., "tomorrow at 2pm", "next Monday at 10am") or ISO 8601 format.'),
      end: z.string().describe('End date/time. Supports natural language or ISO 8601 format. If not specified as a time, defaults to 1 hour after start. For an all-day event, the day after its last day: 2027-01-13 for 2027-01-12 alone.'),
      description: z.string().optional().describe('Event description'),
      location: z.string().optional().describe('Event location'),
      calendar: z.string().optional().describe(
        'Calendar name to create the event in. ' +
        (defaultCalendar
          ? isCalendarGroup(defaultCalendar)
            ? 'A group of calendars cannot hold a new event: name the calendar.'
            : defaultCalendarText(defaultCalendar)
          : 'Defaults to the first calendar you may write to.')
      ),
      allDay: z.boolean().optional().describe('If true, creates an all-day event (DATE format instead of DATE-TIME)'),
      recurrence: z.string().optional().describe('RRULE recurrence string (e.g., "FREQ=WEEKLY;BYDAY=MO", "FREQ=DAILY;COUNT=5", "FREQ=DAILY;UNTIL=20270116"). The event must start on a date of the rule: on a Monday for "FREQ=WEEKLY;BYDAY=MO".'),
      attendees: z
        .array(
          z.object({
            email: z.string().email().describe('Attendee email address'),
            name: z.string().optional().describe('Attendee display name'),
          })
        )
        .optional()
        .describe('People to invite. They will receive an invitation email. Omit for an event without attendees.'),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
    async (params) => {
      try {
        logger.debug({ params }, 'create_event called');

        const approver = approverFor(server);
        const allDay = Boolean(params.allDay);

        const startDate = readEventDate(params.start, 'start', allDay, approver);
        if (!startDate) {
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

        let endDate = readEventDate(params.end, 'end', allDay, approver, { date: startDate, expression: params.start });
        if (!endDate) {
          // If end date is invalid, default to 1 hour after start, or to one day
          endDate = allDay ? nextDay(startDate) : new Date(startDate.getTime() + 60 * 60 * 1000);
          logger.debug({ start: startDate, end: endDate }, 'End date invalid, using the default length');
        }

        // Validate: end must be after start
        const problem = endProblem(startDate, endDate, allDay, approver);
        if (problem) {
          return { content: [{ type: 'text' as const, text: problem }], isError: true };
        }

        const recurrence = params.recurrence?.trim() ? readRule(params.recurrence, allDay) : undefined;

        // Attendees require a configured organizer
        const attendees = params.attendees ?? [];
        if (attendees.length > 0 && !organizer) {
          return {
            content: [
              {
                type: 'text' as const,
                text: 'Cannot invite attendees: no organizer configured. Set DAV_ORGANIZER_EMAIL (and optionally DAV_ORGANIZER_NAME).',
              },
            ],
            isError: true,
          };
        }

        // Resolve target calendar. "all" and a group name several calendars, not one: say so before
        // asking for approval, rather than failing once the user has accepted the write. A calendar
        // that really carries one of those names keeps it.
        const resolvedCalendar = params.calendar || defaultCalendar;
        const target = resolvedCalendar?.trim();
        if (isAllCalendars(target)) {
          return {
            content: [
              {
                type: 'text' as const,
                text: '"all" does not name a calendar: name the calendar to create the event in.\n\nFix: Use list_calendars to see the calendars.',
              },
            ],
            isError: true,
          };
        }
        if (target && isCalendarGroup(target) && !(await calendarService.hasCalendarNamed(target))) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `"${target}" is a group of calendars, not a calendar: name the calendar to create the event in.\n\nFix: Use list_calendars to see the calendars.`,
              },
            ],
            isError: true,
          };
        }

        // The calendar the event will really go to: resolving it now names it in the approval, refuses
        // before it when the account has none it may write to, and is the one the write uses
        let destination: string | undefined;
        let chosenCalendar: Awaited<ReturnType<typeof calendarService.resolveCreateTarget>> | undefined;
        try {
          const chosen = await calendarService.resolveCreateTarget(resolvedCalendar);
          chosenCalendar = chosen;
          destination = typeof chosen.displayName === 'string' ? chosen.displayName : chosen.url;
          // a calendar named by hand and known to be read-only: say it now, not after the approval
          if (params.calendar && calendarService.calendarAccess(chosen) === 'read') {
            return {
              content: [{ type: 'text' as const, text: `The calendar "${destination}" is read-only: name a calendar you may write to.\n\nFix: Use list_calendars to see the calendars and their access.` }],
              isError: true,
            };
          }
        } catch (error) {
          return {
            content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }],
            isError: true,
          };
        }

        // Build iCalendar string with timezone
        const iCalString = buildICalString({
          title: params.title,
          start: startDate,
          end: endDate,
          description: params.description,
          location: params.location,
          allDay,
          recurrence,
          timezone: userTimezone,
          organizer,
          attendees,
        });

        const refused = await approver.gate({
          action: 'create_event',
          details: [
            ['calendar', destination],
            ['title', params.title],
            ['when', approver.span(startDate, endDate, allDay)],
            ['location', params.location],
            ['description', params.description],
            ['recurrence', recurrence],
            ['attendees', approver.notified(attendees.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)), 'invitation_sent')],
          ],
        });
        if (refused) return refused;
        // Create event
        // the calendar itself: two calendars may share a name, and the user approved this one
        const result = await calendarService.createEvent(iCalString, resolvedCalendar, chosenCalendar);

        // Format success response with user timezone
        const displayTimezone = userTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
        const tzOptions: Intl.DateTimeFormatOptions = { timeZone: displayTimezone };

        const calendarText = destination ? ` in calendar "${destination}"` : '';
        const locationText = params.location ? `\nLocation: ${params.location}` : '';
        const descriptionText = params.description ? `\nDescription: ${params.description}` : '';
        const recurrenceText = recurrence ? `\nRecurrence: ${recurrence}` : '';
        const attendeesText = attendees.length > 0
          ? `\nAttendees (invitation sent by the server): ${attendees.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(', ')}`
          : '';

        const timeText = allDay
          ? `When: ${approver.span(startDate, endDate, true)}`
          : `Start: ${startDate.toLocaleString('en-US', tzOptions)} (${displayTimezone})\nEnd: ${endDate.toLocaleString('en-US', tzOptions)}`;

        const responseText = [
          `Event created successfully${calendarText}:`,
          `Title: ${params.title}`,
          timeText,
          locationText,
          descriptionText,
          recurrenceText,
          attendeesText,
          `\nEvent URL: ${result.url}`,
        ]
          .filter(line => line !== '')
          .join('\n');

        logger.info({ url: result.url, calendar: destination }, 'Event created successfully');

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
          logger.warn({ title: params.title }, 'Conflict during create');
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
        logger.error({ err }, 'Error in create_event');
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
