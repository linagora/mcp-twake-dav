/**
 * MCP tool: add_alarm (ALARM-01)
 *
 * Adds a reminder (VALARM) to an existing calendar event.
 * Supports natural language trigger times (e.g., "15 minutes", "1 hour", "1 day").
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Logger } from 'pino';
import type { CalendarService } from '../../caldav/calendar-service.js';
import { ConflictError } from '../../errors.js';
import { addAlarmToEvent } from '../../transformers/event-builder.js';
import { approverFor } from '../../approval.js';
import { defaultCalendarText } from './utils.js';

/**
 * Register the add_alarm tool
 *
 * @param server - MCP server instance
 * @param calendarService - Calendar service for updating events
 * @param logger - Pino logger
 * @param defaultCalendar - Optional default calendar name from config
 */
export function registerAddAlarmTool(
  server: McpServer,
  calendarService: CalendarService,
  logger: Logger,
  defaultCalendar?: string,
): void {
  server.tool(
    'add_alarm',
    'Add a reminder (VALARM) to an existing calendar event. Supports natural language trigger times (e.g., "15 minutes", "1 hour", "1 day"). When the user has not said how long before, ask them. Do not ask the user to confirm: they are shown the event and the reminder, and approve it before it is added.',
    {
      uid: z.string().describe('The UID of the event to add a reminder to. Use search_events to find event UIDs.'),
      trigger: z.string().describe('When to trigger the reminder before the event. Supports natural language (e.g., "15 minutes", "1 hour", "1 day", "15m", "1h", "1d") or iCalendar duration format ("-PT15M").'),
      calendar: z.string().optional().describe(
        'Calendar name to search in, or "all" (which uses the default calendar when one is configured). ' +
        defaultCalendarText(defaultCalendar) + ' A group name searches the calendars of that group.'
      ),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
    async (params) => {
      try {
        logger.debug({ params }, 'add_alarm called');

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

        // Add alarm to event (addAlarmToEvent handles trigger parsing internally)
        const updatedICalString = addAlarmToEvent(event._raw, params.trigger);

        const refused = await approverFor(server).gate({
          action: 'add_alarm',
          details: [
            ['event', approverFor(server).eventLine(event)],
            ['reminder', params.trigger],
          ],
        });
        if (refused) return refused;
        // Update event using etag for optimistic concurrency
        await calendarService.updateEvent(event.url, updatedICalString, event.etag!);

        const responseText = `Reminder added to event: ${event.summary}. Trigger: ${params.trigger}`;

        logger.info({ uid: params.uid, url: event.url, trigger: params.trigger }, 'Alarm added successfully');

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
          logger.warn({ uid: params.uid }, 'Conflict during add_alarm');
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
        logger.error({ err }, 'Error in add_alarm');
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
