/**
 * What the tools that list events show of each one beyond its time and place: its description,
 * recurrence, organizer, categories and link.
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
import { calendarObjects, startFakeDav, type FakeDav } from '../helpers/fake-dav.js';

const logger = pino({ level: 'silent' });
const calendar = (...vevents: string[][]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...vevents.flatMap((lines) => ['BEGIN:VEVENT', 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');
const ical = (...vevent: string[]) => calendar(vevent);
const november = { when: '2026-11-01 to 2026-11-30' };

describe('event details', () => {
  let dav: FakeDav;
  let client: Client;

  beforeAll(async () => {
    dav = await startFakeDav();
    const config = { DAV_URL: dav.url, DAV_AUTH_METHOD: 'basic', DAV_USERNAME: 'u', DAV_PASSWORD: 'p' } as Config;
    const clients = await createDualClients(config, logger);
    const server = createServer(new CalendarService(clients.caldav, logger, config), new AddressBookService(clients.carddav, logger), logger, undefined, undefined, 'UTC');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: 'test', version: '1' }, { capabilities: {} });
    await client.connect(clientTransport);
  });

  afterAll(async () => {
    await client.close();
    await dav.close();
  });

  const serve = (...objects: string[]) => {
    dav.handler = (req) =>
      req.method === 'REPORT'
        ? calendarObjects(objects.map((data, i) => ({ href: `/calendars/u1/Perso/o${i}.ics`, ical: data })))
        : null;
  };
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result as { content: Array<{ text: string }> }).content.map((c) => c.text).join('\n');
    return { text, isError: Boolean(result.isError) };
  };

  it('search_events shows the description it matched, its lines indented', async () => {
    serve(ical('UID:kickoff', 'SUMMARY:Kickoff', 'DTSTART:20261110T090000Z', 'DTEND:20261110T100000Z', 'DESCRIPTION:Agenda: budget review\\nRoom booked by Anne'));

    const { text, isError } = await call('search_events', { query: 'budget', ...november });

    expect(isError, text).toBe(false);
    expect(text).toContain('  Description:\n    Agenda: budget review\n    Room booked by Anne');
  });

  it('get_events_in_range gives each occurrence of a series the rule it repeats by', async () => {
    serve(ical('UID:weekly', 'SUMMARY:Weekly', 'DTSTART:20261103T090000Z', 'DTEND:20261103T093000Z', 'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=2'));

    const { text } = await call('get_events_in_range', november);

    expect(text.match(/ {2}Repeats: FREQ=WEEKLY;BYDAY=TU;COUNT=2\n/g)).toHaveLength(2);
  });

  it('shows who organizes an event, by name and address', async () => {
    serve(ical('UID:board', 'SUMMARY:Board', 'DTSTART:20261112T090000Z', 'DTEND:20261112T100000Z', 'ORGANIZER;CN=Anne Martin:mailto:anne@example.com'));

    const { text } = await call('get_events_in_range', november);

    expect(text).toContain('  Organizer: Anne Martin <anne@example.com>\n');
  });

  it('shows the address of an organizer without a name', async () => {
    serve(ical('UID:board', 'SUMMARY:Board', 'DTSTART:20261112T090000Z', 'DTEND:20261112T100000Z', 'ORGANIZER:mailto:anne@example.com'));

    const { text } = await call('get_events_in_range', november);

    expect(text).toContain('  Organizer: anne@example.com\n');
  });

  it('lists the categories of every CATEGORIES property, each once', async () => {
    serve(ical('UID:cats', 'SUMMARY:Cats', 'DTSTART:20261113T090000Z', 'DTEND:20261113T100000Z', 'CATEGORIES:Work, Project X', 'CATEGORIES:Board,Work'));

    const { text } = await call('get_events_in_range', november);

    expect(text).toContain('  Categories: Work, Project X, Board\n');
  });

  it('gives the link of the event (URL), often where to register', async () => {
    serve(ical('UID:conf', 'SUMMARY:Conference', 'DTSTART:20261116T090000Z', 'DTEND:20261116T170000Z', 'URL:https://events.example.com/register?id=42&amp;lang=fr'));

    const { text } = await call('get_events_in_range', november);

    expect(text).toContain('  Link: https://events.example.com/register?id=42&lang=fr\n');
  });

  describe('a series with a changed occurrence', () => {
    const series = ['UID:team', 'SUMMARY:Team', 'DTSTART:20261103T090000Z', 'DTEND:20261103T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=3', 'ORGANIZER;CN=Anne:mailto:anne@example.com', 'CATEGORIES:Team', 'URL:https://example.com/series'];
    const changed = (...lines: string[]) => ['UID:team', 'SUMMARY:Team', 'ORGANIZER;CN=Bob:mailto:bob@example.com', 'CATEGORIES:Offsite', 'URL:https://example.com/offsite', ...lines];
    /** The lines of the occurrence on that day, up to the next event */
    const occurrence = (text: string, day: string) => text.split('\n\n').find((block) => block.includes(day)) ?? '';

    it('shows the organizer, categories and link of the occurrence, and the series\' on the others', async () => {
      serve(calendar(series, changed('RECURRENCE-ID:20261110T090000Z', 'DTSTART:20261110T090000Z', 'DTEND:20261110T100000Z')));

      const { text } = await call('get_events_in_range', november);

      expect(occurrence(text, 'Nov 10')).toContain('  Organizer: Bob <bob@example.com>\n  Repeats: FREQ=WEEKLY;COUNT=3\n  Categories: Offsite\n  Link: https://example.com/offsite');
      expect(occurrence(text, 'Nov 3')).toContain('  Organizer: Anne <anne@example.com>\n  Repeats: FREQ=WEEKLY;COUNT=3\n  Categories: Team\n  Link: https://example.com/series');
    });

    it('does the same for an occurrence moved to another day', async () => {
      serve(calendar(series, changed('RECURRENCE-ID:20261117T090000Z', 'DTSTART:20261119T090000Z', 'DTEND:20261119T100000Z')));

      const { text } = await call('get_events_in_range', { when: '2026-11-18 to 2026-11-20' });

      expect(occurrence(text, 'Nov 19')).toContain('  Categories: Offsite\n  Link: https://example.com/offsite');
    });

    it('shows the series\' organizer, categories and link on an occurrence that gives none', async () => {
      const bare = ['UID:team', 'SUMMARY:Team moved', 'RECURRENCE-ID:20261110T090000Z', 'DTSTART:20261110T140000Z', 'DTEND:20261110T150000Z'];
      serve(calendar(series, bare));

      const { text } = await call('get_events_in_range', november);

      expect(occurrence(text, 'Team moved')).toContain('  Organizer: Anne <anne@example.com>\n  Repeats: FREQ=WEEKLY;COUNT=3\n  Categories: Team\n  Link: https://example.com/series');
    });
  });
});
