/**
 * Every calendar tool that takes a date reads it in French, or refuses it: a write must never land on
 * a day the user did not name.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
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

/** A local time of December 2026, as iCalendar and CalDAV write it: 20261226T143000Z */
const december = (day: number, hours: number, minutes = 0) =>
  new Date(2026, 11, day, hours, minutes).toISOString().replace(/[-:]|\.\d{3}/g, '');

const ical = (uid: string, start: string, rule = '') =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:${start}\r\nDURATION:PT1H\r\n${rule}SUMMARY:${uid}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

describe('dates in French, in the calendar tools', () => {
  let dav: FakeDav;
  let client: Client;

  beforeAll(async () => {
    // Friday 25 December 2026, 20:00 local time
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 25, 20) });
    dav = await startFakeDav();
    // an address, which list_invitations matches the attendees against
    const config = { DAV_URL: dav.url, DAV_AUTH_METHOD: 'basic', DAV_USERNAME: 'me@example.com', DAV_PASSWORD: 'p' } as Config;
    const clients = await createDualClients(config, logger);
    const server = createServer(new CalendarService(clients.caldav, logger, config), new AddressBookService(clients.carddav, logger), logger, undefined, undefined, undefined, { DAV_APPROVAL: 'client' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: 'test', version: '1' }, { capabilities: {} });
    await client.connect(clientTransport);
    dav.handler = (req) => {
      if (req.method === 'PUT') return { status: 204 };
      if (req.method !== 'REPORT') return null;
      return calendarObjects([
        { href: '/calendars/u1/Perso/saturday.ics', ical: ical('saturday', december(26, 10)) },
        { href: '/calendars/u1/Perso/tuesdays.ics', ical: ical('tuesdays', december(1, 10), 'RRULE:FREQ=WEEKLY\r\n') },
      ]);
    };
  });

  afterAll(async () => {
    vi.useRealTimers();
    await client.close();
    await dav.close();
  });

  beforeEach(() => {
    dav.requests.length = 0;
  });

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return { isError: result.isError ?? false, text: (result as { content: Array<{ text: string }> }).content[0].text };
  };
  const sent = (method: string) => dav.requests.filter((r) => r.method === method).map((r) => r.body).join('\n');

  it.each<[string, Record<string, unknown>]>([
    ['get_events_in_range', { when: 'demain' }],
    ['search_events', { query: 'a', when: 'demain' }],
  ])('%s finds the events of tomorrow', async (name, args) => {
    const { text } = await call(name, args);
    expect(text).toContain('UID: saturday');
    expect(text).not.toContain('UID: tuesdays');
  });

  describe.each<[string, (start: string, end: string) => Record<string, unknown>]>([
    ['check_availability', (start, end) => ({ start, end })],
    ['list_invitations', (start, end) => ({ timeRange: { start, end } })],
  ])('%s', (name, period) => {
    it.each([
      ['demain à 14h30', 'lundi à 18h', december(26, 14, 30), december(28, 18)],
      // whole days
      ['demain', 'lundi', december(26, 0), december(29, 0)],
      // it is Friday, 20:00, and the end comes after the start: from 1 to 4 January
      ['vendredi à 9h', 'lundi à 18h', december(32, 9), december(35, 18)],
      ['vendredi soir', 'vendredi à 19h', december(25, 17), december(25, 19)],
    ])('asks for the times from %s to %s', async (start, end, from, to) => {
      expect(await call(name, period(start, end))).toMatchObject({ isError: false });
      expect(sent('REPORT')).toContain(`start="${from}" end="${to}"`);
    });
  });

  it.each<[string, Record<string, unknown>, string[]]>([
    ['create_event', { title: 'x', start: 'demain à 14h30', end: 'demain à 17h' }, [`DTSTART:${december(26, 14, 30)}`, `DTEND:${december(26, 17)}`]],
    ['create_event', { title: 'x', start: 'vendredi à 9h', end: 'lundi à 18h' }, [`DTSTART:${december(32, 9)}`, `DTEND:${december(35, 18)}`]],
    ['update_event', { uid: 'saturday', start: 'lundi à 9h', end: 'lundi à 10h' }, [`DTSTART:${december(28, 9)}`, `DTEND:${december(28, 10)}`]],
    ['update_event', { uid: 'tuesdays', instanceDate: 'mardi à 10h', title: 'x' }, [`RECURRENCE-ID:${december(29, 10)}`]],
    ['delete_event', { uid: 'tuesdays', instanceDate: 'mardi à 10h' }, [`EXDATE:${december(29, 10)}`]],
  ])('%s writes the times given in %j', async (name, args, lines) => {
    expect(await call(name, args)).toMatchObject({ isError: false });
    for (const line of lines) expect(sent('PUT')).toContain(line);
  });

  describe.each([
    ['mardi 28 decembre', 'which is a Monday, and which new Date() makes 28 December 2001'],
    ['05/01/2027', 'which is 5 January in French and 1 May in American English'],
  ])('%s, %s', (wrong) => {
    it.each<[string, Record<string, unknown>]>([
      ['get_events_in_range', { when: wrong }],
      ['search_events', { query: 'a', when: wrong }],
      ['check_availability', { start: wrong, end: 'demain' }],
      ['check_availability', { start: 'demain', end: wrong }],
      ['list_invitations', { timeRange: { start: wrong, end: 'demain' } }],
      ['create_event', { title: 'x', start: wrong, end: 'demain' }],
      ['update_event', { uid: 'saturday', start: wrong }],
      ['update_event', { uid: 'saturday', end: wrong }],
      ['update_event', { uid: 'tuesdays', instanceDate: wrong, title: 'x' }],
      ['delete_event', { uid: 'tuesdays', instanceDate: wrong }],
    ])('%s refuses it in %j', async (name, args) => {
      const { isError, text } = await call(name, args);
      expect(isError).toBe(true);
      expect(text).toContain(wrong);
      expect(sent('PUT')).toBe('');
    });
  });

  it('create_event refuses an end that is two dates, where it replaces one it cannot read', async () => {
    const { isError, text } = await call('create_event', { title: 'x', start: 'demain à 14h30', end: '05/01/2027 18:00' });
    expect(isError).toBe(true);
    expect(text).toContain('YYYY-MM-DD');
    expect(sent('PUT')).toBe('');
  });
});
