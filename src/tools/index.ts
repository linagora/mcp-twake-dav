/**
 * MCP tool registration aggregator
 *
 * Registers all calendar query tools (Phase 4), contact query tools (Phase 5),
 * calendar write tools (Phase 9), contact write tools (Phase 10),
 * check_availability + MCP annotations (Phase 11),
 * alarm tools (add_alarm, remove_alarm) (Phase 13),
 * and invitation tools (list_invitations, respond_to_invitation) (Phase 16).
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Logger } from 'pino';
import type { CalendarService } from '../caldav/calendar-service.js';
import { isAllCalendars, type CalendarAccess } from '../caldav/access.js';
import type { DAVCalendar } from 'tsdav';
import type { AddressBookService } from '../caldav/addressbook-service.js';
import { setApprover } from '../approval.js';
import { runToolCall } from '../caldav/dav-fetch.js';
import { registerNextEventTool } from './calendar/next-event.js';
import { registerTodaysScheduleTool } from './calendar/today.js';
import { registerDateRangeTool } from './calendar/date-range.js';
import { registerSearchEventsTool } from './calendar/search.js';
import { registerGetEventTool } from './calendar/get-event.js';
import { registerDeleteEventTool } from './calendar/delete-event.js';
import { registerCreateEventTool } from './calendar/create-event.js';
import { registerUpdateEventTool } from './calendar/update-event.js';
import { registerSearchContactsTool } from './contacts/search.js';
import { registerGetContactDetailsTool } from './contacts/details.js';
import { registerListContactsTool } from './contacts/list.js';
import { registerDeleteContactTool } from './contacts/delete-contact.js';
import { registerCreateContactTool } from './contacts/create-contact.js';
import { registerUpdateContactTool } from './contacts/update-contact.js';
import { registerCheckAvailabilityTool } from './calendar/check-availability.js';
import { registerAddAlarmTool } from './calendar/add-alarm.js';
import { registerRemoveAlarmTool } from './calendar/remove-alarm.js';
import { registerListInvitationsTool } from './calendar/list-invitations.js';
import { registerRespondInvitationTool } from './calendar/respond-invitation.js';

/** What list_calendars says a query reads when it names no calendar: its calendar parameter gives the rule */
const DEFAULT_CALENDAR_HINT = 'Without a calendar, or with "all", a query reads the default calendar that its calendar parameter describes.';

/**
 * Extract a display name from a collection (calendar or address book)
 * Falls back to the last meaningful path segment of the URL if displayName is empty.
 *
 * @param obj - Object with optional displayName and url
 * @returns A meaningful display name
 */
function getCollectionDisplayName(obj: { displayName?: string | Record<string, unknown>; url: string }): string {
  if (typeof obj.displayName === 'string' && obj.displayName.trim() !== '') {
    return obj.displayName;
  }
  // Extract last non-empty path segment from URL as fallback
  // e.g. "/addressbooks/user/contacts/" → "contacts"
  const segments = obj.url.replace(/\/+$/, '').split('/');
  const lastSegment = segments[segments.length - 1] || '';
  return lastSegment ? decodeURIComponent(lastSegment) : obj.url;
}

/**
 * Register all MCP tools
 *
 * Phase 4: Registers calendar query tools (CAL-01 through CAL-08)
 * Phase 5: Registers contact query tools (CON-01 through CON-04)
 * Phase 9: Registers calendar write tools (CALW-01 through CALW-03)
 * Phase 10: Registers contact write tools (CONW-01 through CONW-03)
 * Phase 11: Registers check_availability (ADV-01) and MCP annotations on all tools
 * Phase 13: Registers alarm tools (add_alarm, remove_alarm)
 * Phase 16: Registers invitation tools (list_invitations, respond_to_invitation)
 *
 * @param server - MCP server instance
 * @param calendarService - Calendar service for calendar tools
 * @param addressBookService - AddressBook service for contact tools
 * @param logger - Pino logger
 */
export function registerAllTools(
  server: McpServer,
  calendarService: CalendarService,
  addressBookService: AddressBookService,
  logger: Logger,
  defaultCalendar?: string,
  defaultAddressBook?: string,
  userTimezone?: string,
  config?: {
    DAV_USERNAME?: string;
    DAV_ORGANIZER_EMAIL?: string;
    DAV_ORGANIZER_NAME?: string;
    DAV_RECURRING_WRITES?: 'true' | 'false';
    DAV_APPROVAL?: 'elicit' | 'client';
    DAV_APPROVAL_TIMEOUT_MS?: number;
    USER_LANGUAGE?: string;
  },
): void {
  // Prior approval of every write (MCP elicitation), see src/approval.ts
  setApprover(server, {
    mode: config?.DAV_APPROVAL ?? 'elicit',
    language: (config?.USER_LANGUAGE ?? '').toLowerCase().startsWith('fr') ? 'fr' : 'en',
    timeoutMs: config?.DAV_APPROVAL_TIMEOUT_MS ?? 600_000,
    as: config?.DAV_ORGANIZER_NAME || config?.DAV_ORGANIZER_EMAIL || config?.DAV_USERNAME,
    timeZone: userTimezone,
  });

  // Every handler gets the client's cancellation on its DAV requests.
  const registerTool = server.tool.bind(server) as (...args: unknown[]) => unknown;
  server.tool = ((...args: unknown[]) => {
    const handler = args.pop() as (...handlerArgs: unknown[]) => { content: unknown[] };
    return registerTool(...args, (...handlerArgs: unknown[]) => {
      const { signal } = handlerArgs.at(-1) as { signal: AbortSignal };
      return runToolCall(signal, () => handler(...handlerArgs));
    });
  }) as typeof server.tool;

  // A default of "all" reads every calendar in the queries, and is no default at all for the writes:
  // create_event needs one calendar, and the tools that find an event by UID search every calendar without one.
  const writeDefault = defaultCalendar && !isAllCalendars(defaultCalendar) ? defaultCalendar : undefined;

  // Register calendar query tools (Phase 4)
  registerNextEventTool(server, calendarService, logger, defaultCalendar, userTimezone);
  registerTodaysScheduleTool(server, calendarService, logger, defaultCalendar, userTimezone);
  registerDateRangeTool(server, calendarService, logger, defaultCalendar, userTimezone);
  registerSearchEventsTool(server, calendarService, logger, defaultCalendar, userTimezone);
  registerGetEventTool(server, calendarService, logger, userTimezone);

  // Register calendar write tools (Phase 9)
  const recurringWrites = config?.DAV_RECURRING_WRITES !== 'false';
  const organizer = config?.DAV_ORGANIZER_EMAIL
    ? { email: config.DAV_ORGANIZER_EMAIL, name: config.DAV_ORGANIZER_NAME }
    : undefined;
  registerDeleteEventTool(server, calendarService, logger, writeDefault, recurringWrites);
  registerCreateEventTool(server, calendarService, logger, writeDefault, userTimezone, organizer);
  registerUpdateEventTool(server, calendarService, logger, writeDefault, recurringWrites);

  // Register check_availability tool (Phase 11)
  registerCheckAvailabilityTool(server, calendarService, logger, defaultCalendar, userTimezone);

  // Register alarm tools (Phase 13)
  registerAddAlarmTool(server, calendarService, logger, writeDefault);
  registerRemoveAlarmTool(server, calendarService, logger, writeDefault);

  // Register invitation tools (Phase 16)
  registerListInvitationsTool(server, calendarService, logger, userTimezone);
  registerRespondInvitationTool(server, calendarService, logger, config || {});

  // Register list_calendars tool inline (CAL-05)
  server.tool(
    'list_calendars',
    calendarService.ownCalendarsOnly
      ? 'List your calendars.'
      : 'List the calendars of the account, grouped by access: your own, shared with write access, and the ones you may only read.',
    {},
    {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    async () => {
      try {
        logger.debug('list_calendars called');

        // Fetch all calendars
        const calendars = await calendarService.listCalendars();

        if (calendars.length === 0) {
          logger.info('No calendars found');
          return {
            content: [
              {
                type: 'text' as const,
                text: 'No calendars found',
              },
            ],
          };
        }

        const render = (list: DAVCalendar[]) =>
          list
            .map((cal) => {
              const displayName = getCollectionDisplayName(cal);
              return `${displayName}\n  URL: ${cal.url}`;
            })
            .join('\n\n');

        // DAV_CALENDARS=mine: the tools that read see only the user's own calendars, so there is no group to offer
        if (calendarService.ownCalendarsOnly) {
          const own = await calendarService.readableCalendars();
          logger.info({ count: own.length }, 'Own calendars listed');
          return { content: [{ type: 'text' as const, text: `Your calendars (${own.length}):\n\n${render(own)}\n\n${DEFAULT_CALENDAR_HINT}` }] };
        }

        // Group the calendars by what the account may do with them. A calendar whose
        // rights the server does not tell stays in its own section, listed as before.
        const groups: Record<CalendarAccess, DAVCalendar[]> = { mine: [], write: [], read: [] };
        const unknown: DAVCalendar[] = [];
        for (const calendar of calendars) {
          const access = calendarService.calendarAccess(calendar);
          (access ? groups[access] : unknown).push(calendar);
        }

        const sections: string[] = [];
        if (unknown.length === calendars.length) {
          sections.push(`Available calendars (${calendars.length}):\n\n${render(calendars)}`);
        } else {
          const counts = [
            `${groups.mine.length} yours`,
            `${groups.write.length} shared with write access`,
            `${groups.read.length} read-only`,
            ...(unknown.length > 0 ? [`${unknown.length} with access rights unknown`] : []),
          ];
          sections.push(`Available calendars (${calendars.length}): ${counts.join(', ')}`);
          if (groups.mine.length > 0) sections.push(`My calendars (${groups.mine.length}):\n\n${render(groups.mine)}`);
          if (groups.write.length > 0) sections.push(`Shared with write access (${groups.write.length}):\n\n${render(groups.write)}`);
          if (groups.read.length > 0) sections.push(`Read-only (${groups.read.length}):\n\n${render(groups.read)}`);
          if (unknown.length > 0) sections.push(`Access rights unknown (${unknown.length}):\n\n${render(unknown)}`);
          sections.push(`Use calendar: "mine", "writable" (yours and the ones shared with write access), "shared-write" or "read-only" to query one group. ${DEFAULT_CALENDAR_HINT} For every calendar, ask "writable" and "read-only".`);
        }

        const result = sections.join('\n\n');

        logger.info({ count: calendars.length, groups: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])) }, 'Calendars listed');

        return {
          content: [
            {
              type: 'text' as const,
              text: result,
            },
          ],
        };
      } catch (err) {
        logger.error({ err }, 'Error in list_calendars');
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

  // Register contact query tools (Phase 5)
  registerSearchContactsTool(server, addressBookService, logger, defaultAddressBook);
  registerGetContactDetailsTool(server, addressBookService, logger, defaultAddressBook);
  registerListContactsTool(server, addressBookService, logger, defaultAddressBook);

  // Register contact write tools (Phase 10)
  registerDeleteContactTool(server, addressBookService, logger, defaultAddressBook);
  registerCreateContactTool(server, addressBookService, logger, defaultAddressBook);
  registerUpdateContactTool(server, addressBookService, logger, defaultAddressBook);

  // Register list_addressbooks tool inline (CON-04)
  server.tool(
    'list_addressbooks',
    'List all available address books for the authenticated user.',
    {},
    {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    async () => {
      try {
        logger.debug('list_addressbooks called');

        // Fetch all address books
        const addressBooks = await addressBookService.listAddressBooks();

        if (addressBooks.length === 0) {
          logger.info('No address books found');
          return {
            content: [
              {
                type: 'text' as const,
                text: 'No address books found',
              },
            ],
          };
        }

        // Format as list of address book names with URLs
        const formattedAddressBooks = addressBooks
          .map((ab) => {
            const displayName = getCollectionDisplayName(ab);
            return `${displayName}\n  URL: ${ab.url}`;
          })
          .join('\n\n');

        const result = `Available address books (${addressBooks.length}):\n\n${formattedAddressBooks}`;

        logger.info({ count: addressBooks.length }, 'Address books listed');

        return {
          content: [
            {
              type: 'text' as const,
              text: result,
            },
          ],
        };
      } catch (err) {
        logger.error({ err }, 'Error in list_addressbooks');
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
