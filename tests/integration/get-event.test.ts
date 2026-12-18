/**
 * get_event: one event whole, by its UID, in the calendars a read may see
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import pino from 'pino';
import { createDualClients } from '../../src/caldav/client.js';
import { CalendarService } from '../../src/caldav/calendar-service.js';
import { AddressBookService } from '../../src/caldav/addressbook-service.js';
import { createServer } from '../../src/server.js';
import type { Config } from '../../src/config/schema.js';
import { calendarObjects, startFakeDav, type FakeDav, type FakeDavOptions } from '../helpers/fake-dav.js';

const logger = pino({ level: 'silent' });
const ical = (...vevent: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VEVENT', 'DTSTAMP:20260101T000000Z', ...vevent, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');

/** A server with those calendars, and a client of the MCP server over it */
function server(calendars: string[], options: FakeDavOptions = {}, config: Partial<Config> = {}) {
  const s = { dav: undefined as unknown as FakeDav, client: undefined as unknown as Client };

  beforeAll(async () => {
    s.dav = await startFakeDav(calendars, options);
    const settings = { DAV_URL: s.dav.url, DAV_AUTH_METHOD: 'basic', DAV_USERNAME: 'u', DAV_PASSWORD: 'p', ...config } as Config;
    const clients = await createDualClients(settings, logger);
    const mcp = createServer(new CalendarService(clients.caldav, logger, settings), new AddressBookService(clients.carddav, logger), logger, undefined, undefined, 'UTC');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverTransport);
    s.client = new Client({ name: 'test', version: '1' }, { capabilities: {} });
    await s.client.connect(clientTransport);
  });

  afterAll(async () => {
    await s.client.close();
    await s.dav.close();
  });

  return {
    get dav() {
      return s.dav;
    },
    async getEvent(args: Record<string, unknown>) {
      const result = await s.client.callTool({ name: 'get_event', arguments: args });
      const text = (result as { content: Array<{ text: string }> }).content.map((c) => c.text).join('\n');
      return { text, isError: Boolean(result.isError) };
    },
  };
}

describe('get_event', () => {
  const mcp = server(['Perso']);

  /** Answers a calendar-query like the server: with the object only when the query names its UID */
  const serveByUid = (uid: string, data: string) => {
    mcp.dav.handler = (req) => {
      if (req.method !== 'REPORT') return null;
      return calendarObjects(req.body.includes(`>${uid}<`) ? [{ href: `/calendars/u1/Perso/${uid}.ics`, ical: data }] : []);
    };
  };

  it('shows the event whole: its whole description and every attendee', async () => {
    const description = 'x'.repeat(600);
    const attendees = Array.from({ length: 12 }, (_, i) => `ATTENDEE;CN=Person ${i};PARTSTAT=ACCEPTED:mailto:p${i}@example.com`);
    serveByUid('all-hands', ical('UID:all-hands', 'SUMMARY:All hands', 'DTSTART:20261120T090000Z', 'DTEND:20261120T100000Z', `DESCRIPTION:${description}`, ...attendees));

    const { text, isError } = await mcp.getEvent({ uid: 'all-hands' });

    expect(isError, text).toBe(false);
    expect(text).toContain(`  Description:\n    ${description}`);
    expect(text).not.toContain('more characters');
    expect(text).toContain('Person 11 <p11@example.com> (accepted)');
  });

  it('says when no calendar holds the UID, and what to do', async () => {
    serveByUid('elsewhere', ical('UID:elsewhere', 'SUMMARY:Elsewhere', 'DTSTART:20261120T090000Z', 'DTEND:20261120T100000Z'));

    const { text, isError } = await mcp.getEvent({ uid: 'missing' });

    expect(isError).toBe(true);
    expect(text).toBe('No event with UID "missing" was found.\n\nFix: Check the UID in the list that gave it (search_events, get_events_in_range).');
  });
});

describe('get_event with DAV_CALENDARS=mine', () => {
  const mcp = server(['Perso', 'Team'], { sharedWithWrite: ['Team'] }, { DAV_CALENDARS: 'mine' });

  beforeAll(() => {
    // the event is in the calendar a colleague shares with the user
    mcp.dav.handler = (req) =>
      req.method === 'REPORT'
        ? calendarObjects(req.url.startsWith('/calendars/u1/Team/') ? [{ href: '/calendars/u1/Team/standup.ics', ical: ical('UID:standup', 'SUMMARY:Standup', 'DTSTART:20261120T090000Z', 'DTEND:20261120T100000Z') }] : [])
        : null;
  });

  it('looks in your calendars only', async () => {
    mcp.dav.requests.length = 0;

    const { isError, text } = await mcp.getEvent({ uid: 'standup' });

    expect(isError).toBe(true);
    expect(text).toContain('No event with UID "standup" was found.');
    expect(mcp.dav.requests.filter((req) => req.method === 'REPORT').map((req) => req.url)).toEqual(['/calendars/u1/Perso/']);
  });

  it('refuses a calendar shared with you, saying why', async () => {
    const { isError, text } = await mcp.getEvent({ uid: 'standup', calendar: 'Team' });

    expect(isError).toBe(true);
    expect(text).toContain('"Team" is not among the calendars list_calendars gives as yours, and this server reads only those (DAV_CALENDARS=mine)');
  });
});
