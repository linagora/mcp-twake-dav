/**
 * MCP tool: get_event
 *
 * One event whole, by its UID: what the lists cut (the description, the attendees after the first ones).
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Logger } from 'pino';
import type { CalendarService } from '../../caldav/calendar-service.js';
import { formatEvent } from './utils.js';

/**
 * Register the get_event tool
 *
 * @param server - MCP server instance
 * @param calendarService - Calendar service, which finds the event by UID on the server
 * @param logger - Pino logger
 * @param userTimezone - Time zone the event's time is shown in
 */
export function registerGetEventTool(
  server: McpServer,
  calendarService: CalendarService,
  logger: Logger,
  userTimezone?: string,
): void {
  server.tool(
    'get_event',
    'Get one event whole by its UID: its whole description, which the other calendar tools cut after 500 characters, every attendee, its organizer, categories, link and the rule it repeats by. A recurring event shows its first occurrence.',
    {
      uid: z.string().min(1).describe('The UID of the event, as the other calendar tools list it'),
      // a UID names one event: by default it is looked for in every calendar a read may see, not in the default one
      calendar: z.string().optional().describe(
        calendarService.ownCalendarsOnly
          ? 'One of your calendars, by name. Defaults to all your calendars.'
          : 'Calendar to look in, by name, or a group: "mine", "writable", "shared-write" or "read-only". Defaults to every calendar.'
      ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    async (params) => {
      try {
        logger.debug({ params }, 'get_event called');
        const event = await calendarService.findReadableEventByUid(params.uid, params.calendar);
        if (!event) {
          const where = params.calendar ? ` in "${params.calendar}"` : '';
          const fix = params.calendar
            ? 'Check the UID in the list that gave it, or call again without calendar to look in every calendar.'
            : 'Check the UID in the list that gave it (search_events, get_events_in_range).';
          return { content: [{ type: 'text' as const, text: `No event with UID "${params.uid}" was found${where}.\n\nFix: ${fix}` }], isError: true };
        }
        logger.info({ uid: event.uid }, 'Event found');
        return { content: [{ type: 'text' as const, text: formatEvent(event, userTimezone, { allAttendees: true, wholeDescription: true }) }] };
      } catch (err) {
        logger.error({ err }, 'Error in get_event');
        return {
          content: [{ type: 'text' as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
          isError: true,
        };
      }
    }
  );
}
