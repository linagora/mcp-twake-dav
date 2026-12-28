/**
 * An agenda that holds one event, behind a fake DAV server, and the tools that read and write it: a test says what
 * the user sees before and after a call, and what the server receives.
 */

import { afterAll, beforeAll, beforeEach, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import pino from 'pino';
import { createDualClients } from '../../src/caldav/client.js';
import { CalendarService } from '../../src/caldav/calendar-service.js';
import { AddressBookService } from '../../src/caldav/addressbook-service.js';
import { createServer } from '../../src/server.js';
import type { Config } from '../../src/config/schema.js';
import { calendarObjects, startFakeDav, type FakeDav } from './fake-dav.js';

export const PARIS = [
  'BEGIN:VTIMEZONE', 'TZID:Europe/Paris',
  'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'DTSTART:19700329T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'END:VTIMEZONE',
];
export const NEW_YORK = [
  'BEGIN:VTIMEZONE', 'TZID:America/New_York',
  'BEGIN:STANDARD', 'DTSTART:20071104T020000', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'DTSTART:20070311T020000', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'END:VTIMEZONE',
];
export const vevent = (...lines: string[]) => ['BEGIN:VEVENT', 'UID:point', 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'];
export const calendar = (...components: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...components.flat(), 'END:VCALENDAR', ''].join('\r\n');

/** The agenda of the tests of a file, at the time given */
export function useAgenda(now: Date) {
  const logger = pino({ level: 'silent' });
  const config = { DAV_URL: '', DAV_AUTH_METHOD: 'basic', DAV_USERNAME: 'alice@example.com', DAV_PASSWORD: 'p' } as Config;
  let dav: FakeDav;
  let clients: Awaited<ReturnType<typeof createDualClients>>;

  const held = {
    /** What the calendar holds: the event of the test, then what the tools write */
    stored: '',
    /** What the user was asked to approve */
    prompts: [] as string[],
    /** The last search the server received */
    search: '',

    /** The lines of each VEVENT the calendar holds: the series, then the occurrences changed alone */
    vevents: () =>
      held.stored.replace(/\r\n /g, '').split('BEGIN:VEVENT\r\n').slice(1).map((text) => text.split('\r\nEND:VEVENT')[0].split('\r\n')),

    /** A calendar that holds this event, and a user who accepts what they are asked */
    async open(ics: string, timeZone: string | undefined = 'Europe/Paris') {
      held.stored = ics;
      const server = createServer(new CalendarService(clients.caldav, logger, config), new AddressBookService(clients.carddav, logger), logger, undefined, undefined, timeZone);
      const client = new Client({ name: 'test', version: '1' }, { capabilities: { elicitation: { form: {} } } });
      client.setRequestHandler(ElicitRequestSchema, async (req) => {
        held.prompts.push(req.params.message);
        return { action: 'accept', content: {} };
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        return { isError: result.isError ?? false, text: (result as { content: Array<{ text: string }> }).content.map(({ text }) => text).join('\n') };
      };
      return {
        call,
        /** The title and time of the events listed */
        agenda: async (when: string) => {
          const { text } = await call('get_events_in_range', { when });
          return [...text.matchAll(/^(\S.*)\n {2}UID: .*\n {2}(.*)$/gm)].map(([, title, time]) => `${title}: ${time}`);
        },
      };
    },
  };

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now });
    dav = await startFakeDav();
    dav.handler = (req) => {
      if (req.method === 'PUT') {
        held.stored = req.body;
        return { status: 204 };
      }
      if (req.method !== 'REPORT') return null;
      held.search = req.body;
      return calendarObjects([{ href: '/calendars/u1/Perso/point.ics', ical: held.stored }]);
    };
    clients = await createDualClients({ ...config, DAV_URL: dav.url }, logger);
  });

  afterAll(async () => {
    vi.useRealTimers();
    await dav.close();
  });

  beforeEach(() => {
    vi.setSystemTime(now);
    held.prompts = [];
    held.search = '';
  });

  return held;
}
