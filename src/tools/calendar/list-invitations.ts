/**
 * MCP tool: list_invitations (INV-01)
 *
 * Lists pending calendar invitations awaiting user response (PARTSTAT=NEEDS-ACTION).
 * Shows organizer, event title, proposed time, and location.
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Logger } from 'pino';
import { approverFor } from '../../approval.js';
import type { CalendarService } from '../../caldav/calendar-service.js';
import { readEnglish } from './english-dates.js';
import { isFrench, readFrenchMoment } from './french-dates.js';
import type { PeriodStart } from './period-end.js';
import { endProblem } from './user-dates.js';

/**
 * Register the list_invitations tool
 *
 * @param server - MCP server instance
 * @param calendarService - Calendar service for querying invitations
 * @param logger - Pino logger
 * @param userTimezone - Optional user timezone for date formatting
 */
/** Invitations listed at most, so a busy month does not flood the conversation. */
const MAX_LISTED = 50;

export function registerListInvitationsTool(
  server: McpServer,
  calendarService: CalendarService,
  logger: Logger,
  userTimezone?: string,
): void {
  server.tool(
    'list_invitations',
    'List pending calendar invitations awaiting your response. Shows organizer, event title, proposed time, and location for each invitation that needs a response (PARTSTAT=NEEDS-ACTION). After listing, ask the user: "Would you like to accept or decline any of these?"',
    {
      timeRange: z.object({
        start: z.string().describe('Start of time range (ISO 8601 or natural language like "today", "next week")'),
        end: z.string().describe('End of time range (ISO 8601 or natural language)'),
      }).optional().describe('Events in this range (default: from now to 30 days ahead).'),
      calendar: z.string().optional().describe(
        `Calendar to look in, or "all" (the default calendar when one is set, otherwise ${calendarService.ownCalendarsOnly ? 'all your calendars' : 'every calendar'}).`
      ),
    },
    {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    async (params) => {
      try {
        logger.debug({ params }, 'list_invitations called');

        // Parse time range if provided
        let timeRange: { start: string; end: string } | undefined;
        if (params.timeRange) {
          // not parseMoment(): it reads "week 3" as 1 March 2001, and no invitation would be pending then
          const now = new Date();
          const read = (text: string, side: 'from' | 'to', start?: PeriodStart) =>
            isFrench(text) ? readFrenchMoment(text, now, side, start) : readEnglish(text, now, start)[0]?.start.date();
          const startDate = read(params.timeRange.start, 'from');
          const endDate = startDate && read(params.timeRange.end, 'to', { date: startDate, expression: params.timeRange.start });

          if (!startDate || !endDate) {
            throw new Error(`Could not read the range "${params.timeRange.start}" to "${params.timeRange.end}": use ISO dates.`);
          }
          const problem = endProblem(startDate, endDate, false, approverFor(server));
          if (problem) throw new Error(problem);
          timeRange = {
            start: startDate.toISOString(),
            end: endDate.toISOString(),
          };
          logger.debug({ timeRange }, 'Parsed time range filter');
        }

        // Query pending invitations
        const invitations = await calendarService.listPendingInvitations(timeRange, params.calendar);

        if (invitations.length === 0) {
          logger.info('No pending invitations found');
          return {
            content: [{
              type: 'text' as const,
              text: 'No pending invitations.',
            }],
          };
        }

        // Format invitations for display
        const displayTimezone = userTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
        const shown = invitations.slice(0, MAX_LISTED);
        const formatted = shown.map((inv) => {
          const startStr = inv.proposedStart.toLocaleString('en-US', { timeZone: displayTimezone });
          const endStr = inv.proposedEnd.toLocaleString('en-US', { timeZone: displayTimezone });
          const location = inv.location ? `\n  Location: ${inv.location}` : '';

          return `- ${inv.summary}
  Organizer: ${inv.organizer.name} <${inv.organizer.email}>
  When: ${startStr} - ${endStr}${location}
  UID: ${inv.uid}`;
        }).join('\n\n');

        const count = invitations.length > MAX_LISTED
          ? `${invitations.length} total, the first ${MAX_LISTED} shown: ask for a shorter range to see the rest`
          : `${invitations.length}`;
        const result = `Pending invitations (${count}):\n\n${formatted}`;

        logger.info({ count: invitations.length }, 'Listed pending invitations');

        return {
          content: [{
            type: 'text' as const,
            text: result,
          }],
        };
      } catch (err) {
        logger.error({ err }, 'Error in list_invitations');
        return {
          content: [{
            type: 'text' as const,
            text: `Error: ${err instanceof Error ? err.message : String(err)}`,
          }],
          isError: true,
        };
      }
    }
  );
}
