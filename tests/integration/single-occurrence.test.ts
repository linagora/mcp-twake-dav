/**
 * One occurrence of a series, deleted or changed on its own: named by the date the tools list it at, written
 * in the form of the start of its series, which Twake Calendar's server checks, and read back from the agenda.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import pino from 'pino';
import { createDualClients } from '../../src/caldav/client.js';
import { CalendarService } from '../../src/caldav/calendar-service.js';
import { AddressBookService } from '../../src/caldav/addressbook-service.js';
import { createServer } from '../../src/server.js';
import type { Config } from '../../src/config/schema.js';
import { calendarObjects, startFakeDav, type FakeDav } from '../helpers/fake-dav.js';

const logger = pino({ level: 'silent' });

const PARIS = [
  'BEGIN:VTIMEZONE', 'TZID:Europe/Paris',
  'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'DTSTART:19700329T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'END:VTIMEZONE',
];
const NEW_YORK = [
  'BEGIN:VTIMEZONE', 'TZID:America/New_York',
  'BEGIN:STANDARD', 'DTSTART:20071104T020000', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'DTSTART:20070311T020000', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'END:VTIMEZONE',
];
const vevent = (...lines: string[]) => ['BEGIN:VEVENT', 'UID:point', 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'];
const calendar = (...components: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...components.flat(), 'END:VCALENDAR', ''].join('\r\n');

// Saturday 26 December 2026 at 10:00 in Paris
const NOW = new Date('2026-12-26T09:00:00Z');

// Tuesday 1 December 2026 at 10:00 in Paris
const TIMES = ['DTSTART;TZID=Europe/Paris:20261201T100000', 'DTEND;TZID=Europe/Paris:20261201T110000'];
const TUESDAYS = [...TIMES, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point'];

/**
 * A series every week from 1 December 2026, in each form a DTSTART can take: its times, the day its occurrence of
 * 29 December is on for the user, the slot of that occurrence and how it ends
 */
const FORMS: Array<{ form: string; times: string[]; day: string; slot: string; ends: string; timeZone?: string }> = [
  { form: 'UTC', times: ['DTSTART:20261201T090000Z', 'DTEND:20261201T100000Z'], day: '2026-12-29', slot: ':20261229T090000Z', ends: 'DTEND:20261229T100000Z' },
  // 8 PM in New York is 2 AM on the next day in Paris: the user names the day they see
  {
    form: 'another time zone', times: ['DTSTART;TZID=America/New_York:20261201T200000', 'DTEND;TZID=America/New_York:20261201T210000'],
    day: '2026-12-30', slot: ';TZID=America/New_York:20261229T200000', ends: 'DTEND;TZID=America/New_York:20261229T210000',
  },
  { form: 'no time zone', times: ['DTSTART:20261201T100000', 'DTEND:20261201T110000'], day: '2026-12-29', slot: ':20261229T100000', ends: 'DTEND:20261229T110000', timeZone: '' },
  {
    form: 'a time zone the file does not define', times: ['DTSTART;TZID=Somewhere:20261201T100000', 'DTEND;TZID=Somewhere:20261201T110000'],
    day: '2026-12-29', slot: ';TZID=Somewhere:20261229T100000', ends: 'DTEND;TZID=Somewhere:20261229T110000', timeZone: '',
  },
  { form: 'whole days', times: ['DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261203'], day: '2026-12-29', slot: ';VALUE=DATE:20261229', ends: 'DTEND;VALUE=DATE:20261231' },
  { form: 'a start and a duration', times: ['DTSTART;TZID=Europe/Paris:20261201T100000', 'DURATION:PT1H'], day: '2026-12-29', slot: ';TZID=Europe/Paris:20261229T100000', ends: 'DURATION:PT1H' },
  {
    form: 'two time zones', times: ['DTSTART;TZID=Europe/Paris:20261201T100000', 'DTEND;TZID=America/New_York:20261201T060000'],
    day: '2026-12-29', slot: ';TZID=Europe/Paris:20261229T100000', ends: 'DTEND;TZID=America/New_York:20261229T060000',
  },
];

describe('one occurrence of a series', () => {
  let dav: FakeDav;
  let clients: Awaited<ReturnType<typeof createDualClients>>;
  /** What the calendar holds: the series of the test, then what the tools write */
  let stored: string;
  /** What the user was asked to approve */
  let prompts: string[];
  const config = { DAV_URL: '', DAV_AUTH_METHOD: 'basic', DAV_USERNAME: 'alice@example.com', DAV_PASSWORD: 'p' } as Config;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    dav = await startFakeDav();
    dav.handler = (req) => {
      if (req.method === 'PUT') {
        stored = req.body;
        return { status: 204 };
      }
      return req.method === 'REPORT' ? calendarObjects([{ href: '/calendars/u1/Perso/point.ics', ical: stored }]) : null;
    };
    clients = await createDualClients({ ...config, DAV_URL: dav.url }, logger);
  });

  afterAll(async () => {
    vi.useRealTimers();
    await dav.close();
  });

  beforeEach(() => {
    vi.setSystemTime(NOW);
    prompts = [];
  });

  /** The occurrences the calendar holds changed alone, each as the lines of its VEVENT */
  const exceptions = () =>
    stored.replace(/\r\n /g, '').split('BEGIN:VEVENT\r\n').slice(2).map((text) => text.split('\r\nEND:VEVENT')[0].split('\r\n'));

  /** A calendar that holds this series, and a user who accepts what they are asked */
  async function open(ics: string, timeZone: string | undefined = 'Europe/Paris') {
    stored = ics;
    const server = createServer(new CalendarService(clients.caldav, logger, config), new AddressBookService(clients.carddav, logger), logger, undefined, undefined, timeZone);
    const client = new Client({ name: 'test', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      prompts.push(req.params.message);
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
      deleteOn: (instanceDate: string, batch?: { batchId?: string }) => call('delete_event', { uid: 'point', instanceDate, ...batch }),
      changeOn: (instanceDate: string, changes: Record<string, string | undefined>) => call('update_event', { uid: 'point', instanceDate, ...changes }),
      /** The title and time of the events listed */
      agenda: async (when = '2026-12-28 to 2027-01-06') => {
        const { text } = await call('get_events_in_range', { when });
        return [...text.matchAll(/^(\S.*)\n {2}UID: .*\n {2}(.*)$/gm)].map(([, title, time]) => `${title}: ${time}`);
      },
    };
  }

  it('delete_event removes the occurrence of the day given, and no other', async () => {
    const { deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS)));
    expect(await agenda()).toEqual(['Point: Tue, Dec 29, 10:00 AM - 11:00 AM (Europe/Paris)', 'Point: Tue, Jan 5, 10:00 AM - 11:00 AM (Europe/Paris)']);
    expect(await deleteOn('2026-12-29')).toMatchObject({ isError: false });
    expect(await agenda()).toEqual(['Point: Tue, Jan 5, 10:00 AM - 11:00 AM (Europe/Paris)']);
    expect(stored).toContain('\r\nEXDATE;TZID=Europe/Paris:20261229T100000\r\n');
  });

  it.each(FORMS)('delete_event excludes an occurrence in the form of its series: $form', async ({ times, day, slot, timeZone }) => {
    const { deleteOn, agenda } = await open(calendar(PARIS, NEW_YORK, vevent(...times, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point')), timeZone);
    const [, next] = await agenda();
    expect(await deleteOn(day)).toMatchObject({ isError: false });
    expect(await agenda()).toEqual([next]);
    expect(stored).toContain(`\r\nEXDATE${slot}\r\n`);
  });

  it.each(FORMS)('update_event changes one occurrence in the form of its series: $form', async ({ times, day, slot, ends, timeZone }) => {
    const { changeOn, agenda } = await open(calendar(PARIS, NEW_YORK, vevent(...times, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point')), timeZone);
    const [occurrence, next] = await agenda();
    expect(await changeOn(day, { title: 'Changed' })).toMatchObject({ isError: false });
    expect(await agenda()).toEqual([occurrence.replace('Point', 'Changed'), next]);
    expect(exceptions()).toEqual([expect.arrayContaining([`RECURRENCE-ID${slot}`, `DTSTART${slot}`, ends, 'SUMMARY:Changed'])]);
  });

  it('update_event keeps what it does not change of the occurrence, and the whole series', async () => {
    const kept = [
      'SUMMARY:Point', 'DESCRIPTION:Weekly', 'STATUS:TENTATIVE', 'TRANSP:TRANSPARENT', 'ORGANIZER;CN=Alice:mailto:alice@example.com',
      'ATTENDEE;CN=Bob;PARTSTAT=ACCEPTED:mailto:bob@example.com', 'X-OPENPAAS-VIDEOCONFERENCE:https://visio.example.com/point',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:Reminder', 'END:VALARM',
    ];
    const series = vevent(
      ...TIMES, 'RRULE:FREQ=WEEKLY', 'RDATE;TZID=Europe/Paris:20270201T150000', 'EXRULE:FREQ=YEARLY', 'EXDATE;TZID=Europe/Paris:20261222T100000', 'SEQUENCE:3', ...kept,
    );
    const { changeOn } = await open(calendar(PARIS, series));
    expect(await changeOn('2026-12-29', { location: 'Room 2' })).toMatchObject({ isError: false });
    expect(exceptions()).toEqual([expect.arrayContaining([...kept, 'LOCATION:Room 2', 'SEQUENCE:4', 'DTSTAMP:20261226T090000Z'])]);
    expect(exceptions()[0].join('\n')).not.toMatch(/RRULE|RDATE|EXRULE|EXDATE/);
    expect(stored).toContain(series.join('\r\n'));
  });

  // A RECURRENCE-ID is kept as it is written: Twake Calendar's server refuses a guest who gives it a time zone
  it.each([
    ['TZID', 'RECURRENCE-ID;TZID=Europe/Paris:20261229T100000'],
    ['UTC', 'RECURRENCE-ID:20261229T090000Z'],
    ['no time zone', 'RECURRENCE-ID:20261229T100000'],
  ])('update_event changes again an occurrence already changed, by the date it is now on (RECURRENCE-ID in %s)', async (_form, recurrenceId) => {
    const change = (...lines: string[]) =>
      vevent(recurrenceId, 'DTSTART;TZID=Europe/Paris:20261230T140000', 'DTEND;TZID=Europe/Paris:20261230T153000', ...lines);
    // two of them for one occurrence: the last one is what the tools show
    const { changeOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), change('SUMMARY:First'), change('SUMMARY:Second', 'LOCATION:Room 1', 'SEQUENCE:2')));
    expect(await agenda()).toEqual(['Second: Wed, Dec 30, 2:00 PM - 3:30 PM (Europe/Paris)', 'Point: Tue, Jan 5, 10:00 AM - 11:00 AM (Europe/Paris)']);
    expect(await changeOn('2026-12-30', { title: 'Third' })).toMatchObject({ isError: false, text: expect.stringMatching(/^Occurrence modified: Second on 2026-12-30 14:00\n/) });
    expect(await agenda()).toEqual(['Third: Wed, Dec 30, 2:00 PM - 3:30 PM (Europe/Paris)', 'Point: Tue, Jan 5, 10:00 AM - 11:00 AM (Europe/Paris)']);
    expect(exceptions()).toEqual([expect.arrayContaining([recurrenceId, 'LOCATION:Room 1', 'SEQUENCE:3'])]);
  });

  const TWO_DAYS = ['DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261203'];
  const NEW_START = { start: '2026-12-30T15:00:00+01:00' };
  const NEW_END = { end: '2026-12-29T12:00:00+01:00' };
  it.each<[string, string[], Record<string, string>, string, string[]]>([
    ['a new start keeps the duration', TIMES, NEW_START, 'Wed, Dec 30, 3:00 PM - 4:00 PM (Europe/Paris)', ['DTEND:20261230T150000Z', 'DTSTART:20261230T140000Z']],
    ['a new end keeps the start', TIMES, NEW_END, 'Tue, Dec 29, 10:00 AM - 12:00 PM (Europe/Paris)', ['DTEND:20261229T110000Z', 'DTSTART;TZID=Europe/Paris:20261229T100000']],
    ['a new start and a new end', TIMES, { ...NEW_START, end: '2026-12-30T16:30:00+01:00' }, 'Wed, Dec 30, 3:00 PM - 4:30 PM (Europe/Paris)', ['DTEND:20261230T153000Z', 'DTSTART:20261230T140000Z']],
    ['a new start, of days', TWO_DAYS, { start: '2026-12-30' }, 'Wed, Dec 30 – Thu, Dec 31 (all day)', ['DTEND;VALUE=DATE:20270101', 'DTSTART;VALUE=DATE:20261230']],
    ['a new end, of days', TWO_DAYS, { end: '2027-01-01' }, 'Tue, Dec 29 – Thu, Dec 31 (all day)', ['DTEND;VALUE=DATE:20270101', 'DTSTART;VALUE=DATE:20261229']],
    ['a new start and a new end, of days', TWO_DAYS, { start: '2026-12-30', end: '2026-12-31' }, 'Wed, Dec 30 (all day)', ['DTEND;VALUE=DATE:20261231', 'DTSTART;VALUE=DATE:20261230']],
    // a series may give a duration for its end, or no end at all
    ['a new start, with a duration', [TIMES[0], 'DURATION:PT1H'], NEW_START, 'Wed, Dec 30, 3:00 PM - 4:00 PM (Europe/Paris)', ['DTEND:20261230T150000Z', 'DTSTART:20261230T140000Z']],
    ['a new end, with a duration', [TIMES[0], 'DURATION:PT1H'], NEW_END, 'Tue, Dec 29, 10:00 AM - 12:00 PM (Europe/Paris)', ['DTEND:20261229T110000Z', 'DTSTART;TZID=Europe/Paris:20261229T100000']],
    ['a new end, of one day', [TWO_DAYS[0]], { end: '2026-12-31' }, 'Tue, Dec 29 – Wed, Dec 30 (all day)', ['DTEND;VALUE=DATE:20261231', 'DTSTART;VALUE=DATE:20261229']],
  ])('update_event moves one occurrence: %s', async (_case, times, changes, moved, written) => {
    const { changeOn, agenda } = await open(calendar(PARIS, vevent(...times, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point')));
    const [, next] = await agenda();
    expect(await changeOn('2026-12-29', changes)).toMatchObject({ isError: false });
    expect(await agenda()).toEqual([`Point: ${moved}`, next]);
    expect(exceptions()[0].filter((line) => /^(DTSTART|DTEND|DURATION)/.test(line)).sort()).toEqual(written);
  });

  // Whole days end at midnight, the day the clocks change included: 25 October 2026 in Paris, 1 November in New York
  it.each(['2026-10-24', '2026-10-31'])('update_event moves whole days across a change of the clocks (%s)', async (day) => {
    const { changeOn } = await open(calendar(vevent(...TWO_DAYS, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point')));
    expect(await changeOn('2026-12-29', { start: `${day}T00:00:00` })).toMatchObject({ isError: false });
    const [start, end] = [day, day === '2026-10-24' ? '2026-10-26' : '2026-11-02'].map((date) => date.replaceAll('-', ''));
    expect(exceptions()).toEqual([expect.arrayContaining([`DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`])]);
  });

  it('one approval covers several occurrences, each shown by its date', async () => {
    const { call, deleteOn, changeOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS)));
    const actions = [
      { tool: 'delete_event', arguments: { uid: 'point', instanceDate: '2026-12-29' } },
      { tool: 'update_event', arguments: { uid: 'point', instanceDate: '2027-01-05', title: 'Changed' } },
    ];
    const batchId = /"batchId":"(\w+)"/.exec((await call('approve_batch', { actions })).text)?.[1];
    expect(prompts).toEqual([expect.stringMatching(/Occurrence: 2026-12-29 10:00\n[^]*Occurrence: 2027-01-05 10:00\n/)]);
    expect(await deleteOn('2026-12-29', { batchId })).toMatchObject({ isError: false });
    expect(await changeOn('2027-01-05', { title: 'Changed', batchId })).toMatchObject({ isError: false });
    expect(await agenda()).toEqual(['Changed: Tue, Jan 5, 10:00 AM - 11:00 AM (Europe/Paris)']);
    expect(prompts).toHaveLength(1);
  });

  it.each<[string, string[], Record<string, string>, string]>([
    ['its start', TIMES, { end: '2026-12-29T10:00:00+01:00' }, 'Start: 2026-12-29 10:00, End: 2026-12-29 10:00'],
    ['its new start', TIMES, { ...NEW_START, end: '2026-12-30T14:00:00+01:00' }, 'Start: 2026-12-30 15:00, End: 2026-12-30 14:00'],
    ['its first day', TWO_DAYS, { end: '2026-12-29' }, 'Start: 2026-12-29, End: 2026-12-29'],
    ['its new first day', TWO_DAYS, { start: '2026-12-30T09:00', end: '2026-12-30T18:00' }, 'Start: 2026-12-30, End: 2026-12-30'],
  ])('update_event refuses an end that is not after %s', async (_case, times, changes, problem) => {
    const { changeOn } = await open(calendar(PARIS, vevent(...times, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point')));
    const before = stored;
    expect(await changeOn('2026-12-29', changes)).toEqual({ isError: true, text: `End date must be after start date. ${problem}` });
    expect(stored).toBe(before);
    expect(prompts).toEqual([]);
  });

  it.each<[string, string[], string[], string, string, string, string]>([
    ['of another length', TIMES, ['RECURRENCE-ID;TZID=Europe/Paris:20261229T100000', 'DTSTART;TZID=Europe/Paris:20261229T140000', 'DTEND;TZID=Europe/Paris:20261229T153000'],
      'Tue, Dec 29, 2:00 PM - 3:30 PM (Europe/Paris)', '2026-12-30T15:00:00+01:00', '2026-12-29 14:00', 'Wed, Dec 30, 3:00 PM - 4:30 PM (Europe/Paris)'],
    ['a meeting in a series of days', TWO_DAYS, ['RECURRENCE-ID;VALUE=DATE:20261229', 'DTSTART;TZID=Europe/Paris:20261229T140000', 'DTEND;TZID=Europe/Paris:20261229T153000'],
      'Tue, Dec 29, 2:00 PM - 3:30 PM (Europe/Paris)', '2026-12-30T15:00:00+01:00', '2026-12-29 14:00', 'Wed, Dec 30, 3:00 PM - 4:30 PM (Europe/Paris)'],
    ['a day in a series of meetings', TIMES, ['RECURRENCE-ID;TZID=Europe/Paris:20261229T100000', 'DTSTART;VALUE=DATE:20261229', 'DTEND;VALUE=DATE:20261230'],
      'Tue, Dec 29 (all day)', '2026-12-30', '2026-12-29', 'Wed, Dec 30 (all day)'],
  ])('update_event moves an occurrence already changed as it is: %s', async (_case, times, changed, listed, start, occurrence, moved) => {
    const { changeOn, agenda } = await open(calendar(PARIS, vevent(...times, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point'), vevent(...changed, 'SUMMARY:Point')));
    const [before, next] = await agenda();
    expect(before).toBe(`Point: ${listed}`);
    expect(await changeOn('2026-12-29', { start })).toMatchObject({ isError: false });
    expect(prompts).toEqual([expect.stringContaining(`\nOccurrence: ${occurrence}\n`)]);
    expect(await agenda()).toEqual([`Point: ${moved}`, next]);
  });

  it('update_event moves an occurrence that was already moved from weeks away', async () => {
    const day = vevent('RECURRENCE-ID;TZID=Europe/Paris:20261208T100000', 'DTSTART;VALUE=DATE:20261231', 'DTEND;VALUE=DATE:20270101', 'SUMMARY:Day');
    const { changeOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), day));
    const [first, moved, next] = await agenda();
    expect(moved).toBe('Day: Thu, Dec 31 (all day)');
    expect(await changeOn('2026-12-31', { start: '2027-01-04' })).toMatchObject({ isError: false });
    expect(await agenda()).toEqual([first, 'Day: Mon, Jan 4 (all day)', next]);
    expect(exceptions()).toEqual([expect.arrayContaining(['RECURRENCE-ID;TZID=Europe/Paris:20261208T100000'])]);
  });

  // The clocks go back during the night of 24 October: its 8 hours end at 6:00, as RFC 5545 repeats an exact duration
  it('update_event keeps the times of an occurrence during which the clocks change', async () => {
    const night = vevent('DTSTART;TZID=Europe/Paris:20261001T230000', 'DTEND;TZID=Europe/Paris:20261002T070000', 'RRULE:FREQ=WEEKLY;BYDAY=SA', 'SUMMARY:Night');
    const { changeOn, agenda } = await open(calendar(PARIS, night));
    const [before] = await agenda('2026-10-24 to 2026-10-25');
    expect(await changeOn('2026-10-24', { title: 'Changed' })).toMatchObject({ isError: false });
    expect(await agenda('2026-10-24 to 2026-10-25')).toEqual([before.replace('Night', 'Changed')]);
    expect(exceptions()).toEqual([expect.arrayContaining(['DTSTART;TZID=Europe/Paris:20261024T230000', 'DTEND;TZID=Europe/Paris:20261025T060000'])]);
  });

  // ical.js gives another instant to a time in Paris near the hour the clocks skip or repeat: the end is then in UTC
  it.each([
    ['2027-03-28', '20261001T013000', '20261001T020000', '2027-03-26 to 2027-03-30', 'Sun, Mar 28, 1:30 AM - 3:00 AM (Europe/Paris)', 'DTEND:20270328T010000Z'],
    ['2026-10-24', '20261001T220000', '20261002T023000', '2026-10-22 to 2026-10-26', 'Sat, Oct 24, 10:00 PM - 2:30 AM (Europe/Paris)', 'DTEND:20261025T003000Z'],
  ])('update_event keeps the end of an occurrence when the clocks change at that time (%s)', async (day, start, end, when, listed, dtend) => {
    const nightly = vevent(`DTSTART;TZID=Europe/Paris:${start}`, `DTEND;TZID=Europe/Paris:${end}`, 'RRULE:FREQ=DAILY', 'SUMMARY:Night');
    const { changeOn, agenda } = await open(calendar(PARIS, nightly));
    const before = await agenda(when);
    expect(before).toContain(`Night: ${listed}`);
    expect(await changeOn(day, { title: 'Changed' })).toMatchObject({ isError: false });
    expect(await agenda(when)).toEqual(before.map((line) => (line === `Night: ${listed}` ? `Changed: ${listed}` : line)));
    expect(exceptions()).toEqual([expect.arrayContaining([dtend])]);
  });

  it.each([
    [NEW_START, 'New start time is after the existing end time. Please also update the end time.'],
    [{ ...NEW_START, end: '2026-12-30T14:00:00+01:00' }, 'End date must be after start date.'],
  ])('update_event still checks the new times of a whole series against its first occurrence: %o', async (times, problem) => {
    const { call } = await open(calendar(PARIS, vevent(...TUESDAYS)));
    const before = stored;
    expect(await call('update_event', { uid: 'point', ...times })).toEqual({ isError: true, text: expect.stringContaining(problem) });
    expect(stored).toBe(before);
  });

  // The end is told even when it only follows the start; the one of whole days is the last of them, as the tools list it
  it.each<[string, string[], Record<string, string>, string, string]>([
    ['2026-12-29 10:00', TIMES, { title: 'Moved', ...NEW_START, location: 'Room 2' },
      'title → Moved\nstart → 2026-12-30 15:00\nend → 2026-12-30 16:00\nlocation → Room 2', 'title: "Moved", start: 2026-12-30 15:00, end: 2026-12-30 16:00, location: "Room 2"'],
    ['2026-12-29', TWO_DAYS, { start: '2026-12-30', description: 'Agenda' },
      'start → 2026-12-30\nend → 2026-12-31\ndescription → Agenda', 'start: 2026-12-30, end: 2026-12-31, description: "Agenda"'],
  ])('update_event tells what changes in the occurrence of %s, on the clock of the user', async (start, times, changes, asked, answered) => {
    const { changeOn } = await open(calendar(PARIS, vevent(...times, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point', 'ATTENDEE;CN=Bob:mailto:bob@example.com')));
    const { text } = await changeOn(start, changes);
    expect(prompts).toEqual([expect.stringContaining(`\nOccurrence: ${start}\nChanges: \n${asked}\nNotified: Bob (`)]);
    expect(text).toContain(`Occurrence modified: Point on ${start}\nChanges: ${answered}\n`);
  });

  // Said on Saturday 26 December 2026 at 10:00 in Paris, of a meeting held there every day at 10:00
  it.each([
    ['2026-12-29 10:00', '20261229'],
    ['2026-12-29T10:00:00', '20261229'],
    ['2026-12-29T09:00:00Z', '20261229'],
    ['2026-12-29T10:00:00+01:00', '20261229'],
    ['2026-12-29T01:00:00-08:00', '20261229'],
    // as the tools list it
    ['Tue, Dec 29, 10:00 AM - 11:00 AM (Europe/Paris)', '20261229'],
    ['tomorrow', '20261227'],
    ['tomorrow at 10am', '20261227'],
    ['Saturday', '20261226'],
    ['Tuesday', '20261229'],
    ['Tuesday morning', '20261229'],
    // the next one, although yesterday is nearer
    ['Friday', '20270101'],
    ['last Friday', '20261225'],
    ['Dec 22', '20261222'],
    ['Tue, Dec 22', '20261222'],
    ['mardi', '20261229'],
    ['mardi matin', '20261229'],
    ['mardi à 10h', '20261229'],
    ['vendredi dernier', '20261225'],
    ['5 janvier', '20270105'],
  ])('delete_event reads the date of the occurrence: %s', async (instanceDate, day) => {
    const { deleteOn } = await open(calendar(PARIS, vevent(...TIMES, 'RRULE:FREQ=DAILY', 'SUMMARY:Point')));
    expect(await deleteOn(instanceDate)).toMatchObject({ isError: false });
    expect(stored).toContain(`\r\nEXDATE;TZID=Europe/Paris:${day}T100000\r\n`);
  });

  it.each([
    ['2026-12-29 15:00', '150000'],
    ['2026-12-29T14:00:00Z', '150000'],
    ['Tue, Dec 29, 3:00 PM - 4:00 PM (Europe/Paris)', '150000'],
    ['Tuesday at 10am', '100000'],
    ['mardi à 15h', '150000'],
  ])('delete_event takes the time given, of a meeting held twice a day: %s', async (instanceDate, time) => {
    const { deleteOn } = await open(calendar(PARIS, vevent(...TIMES, 'RRULE:FREQ=DAILY;BYHOUR=10,15', 'SUMMARY:Point')));
    expect(await deleteOn(instanceDate)).toMatchObject({ isError: false });
    expect(stored).toContain(`\r\nEXDATE;TZID=Europe/Paris:20261229T${time}\r\n`);
  });

  it('delete_event takes the day of the user, not the one of UTC nor of its own process', async () => {
    const nightly = calendar(PARIS, vevent('DTSTART;TZID=Europe/Paris:20261201T003000', 'DTEND;TZID=Europe/Paris:20261201T010000', 'RRULE:FREQ=DAILY', 'SUMMARY:Point'));
    const { deleteOn } = await open(nightly);
    expect(await deleteOn('2026-12-28T23:30:00Z')).toMatchObject({ isError: false });
    expect(stored).toContain('\r\nEXDATE;TZID=Europe/Paris:20261229T003000\r\n');

    // Sunday 27 December at 00:15 in Paris
    vi.setSystemTime(new Date('2026-12-26T23:15:00Z'));
    for (const today of ['today', "aujourd'hui"]) {
      stored = nightly;
      expect(await deleteOn(today)).toMatchObject({ isError: false });
      expect(stored).toContain('\r\nEXDATE;TZID=Europe/Paris:20261227T003000\r\n');
    }
  });

  // 8 PM on 29 December in Los Angeles is already the 30th in UTC, and 8 AM in Auckland is still the 28th
  it.each([
    ['America/Los_Angeles', 'DTSTART:20261202T040000Z', 'EXDATE:20261230T040000Z'],
    ['Pacific/Auckland', 'DTSTART:20261130T190000Z', 'EXDATE:20261228T190000Z'],
  ])('delete_event finds the whole day of a user far from UTC: %s', async (timeZone, start, exdate) => {
    const { deleteOn } = await open(calendar(vevent(start, 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point')), timeZone);
    expect(await deleteOn('2026-12-29')).toMatchObject({ isError: false });
    expect(stored).toContain(`\r\n${exdate}\r\n`);
  });

  // The clocks never change in Tokyo, but may do so where this process is: New York, Paris, Auckland
  it.each([
    ['2027-03-14 02:30', '20270313T173000Z'],
    ['2027-03-28 02:30', '20270327T173000Z'],
    ['2027-09-26 02:30', '20270925T173000Z'],
  ])('delete_event takes a time the clocks skip elsewhere: %s', async (instanceDate, slot) => {
    const { deleteOn } = await open(calendar(vevent('DTSTART:20261201T173000Z', 'DURATION:PT1H', 'RRULE:FREQ=DAILY', 'SUMMARY:Point')), 'Asia/Tokyo');
    expect(await deleteOn(instanceDate)).toMatchObject({ isError: false });
    expect(stored).toContain(`\r\nEXDATE:${slot}\r\n`);
  });

  // Whole days have no hour: neither the one given nor its time zone changes the day
  it.each(['2026-12-29', '2026-12-29T00:00:00', '2026-12-29T00:00:00Z', 'Tue, Dec 29 (all day)', 'Tuesday at 10am', 'mardi à 10h'])(
    'delete_event reads the day of an occurrence on whole days: %s', async (instanceDate) => {
      const { deleteOn } = await open(calendar(vevent(...TWO_DAYS, 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point')), 'America/Los_Angeles');
      expect(await deleteOn(instanceDate)).toMatchObject({ isError: false });
      expect(stored).toContain('\r\nEXDATE;VALUE=DATE:20261229\r\n');
    });

  it('delete_event removes an occurrence that its series gives twice', async () => {
    const { deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS, 'RDATE;TZID=Europe/Paris:20261229T100000')));
    const [occurrence, next] = await agenda();
    expect(occurrence).toContain('Tue, Dec 29');
    expect(await deleteOn('2026-12-29')).toMatchObject({ isError: false });
    expect(await agenda()).toEqual([next]);
  });

  const cancelled = vevent('RECURRENCE-ID;TZID=Europe/Paris:20261229T100000', 'DTSTART;TZID=Europe/Paris:20261229T100000', 'DTEND;TZID=Europe/Paris:20261229T110000', 'STATUS:CANCELLED', 'SUMMARY:Point');
  const movedOntoIt = vevent('RECURRENCE-ID;TZID=Europe/Paris:20261222T100000', 'DTSTART;TZID=Europe/Paris:20261229T100000', 'DTEND;TZID=Europe/Paris:20261229T110000', 'SUMMARY:Point');
  it.each<[string, string, string[][], string]>([
    ['no occurrence that day', '2026-12-28', [vevent(...TUESDAYS)],
      'No occurrence of "Point" starts on 2026-12-28. The closest: 2026-12-22 10:00, 2026-12-29 10:00. Call again with the right one as instanceDate.'],
    ['none at that time', '2026-12-29 09:00', [vevent(...TUESDAYS)],
      'No occurrence of "Point" starts on 2026-12-29 09:00. The closest: 2026-12-22 10:00, 2026-12-29 10:00. Call again with the right one as instanceDate.'],
    ['a day before the first one', '2026-11-24', [vevent(...TUESDAYS)],
      'No occurrence of "Point" starts on 2026-11-24. The closest: 2026-12-01 10:00. Call again with the right one as instanceDate.'],
    ['a cancelled one', '2026-12-29', [vevent(...TUESDAYS), cancelled],
      'No occurrence of "Point" starts on 2026-12-29. The closest: 2026-12-22 10:00, 2027-01-05 10:00. Call again with the right one as instanceDate.'],
    ['none for a year', '2028-12-26', [vevent(...TIMES, 'RRULE:FREQ=WEEKLY;COUNT=5', 'SUMMARY:Point')],
      'No occurrence of "Point" starts within a year of 2028-12-26. Find its dates with get_events_in_range or search_events.'],
    ['two that day', '2026-12-29', [vevent(...TIMES, 'RRULE:FREQ=DAILY;BYHOUR=10,15', 'SUMMARY:Point')],
      '2 occurrences of "Point" start on 2026-12-29: 2026-12-29 10:00, 2026-12-29 15:00. Call again with the date and time of the right one as instanceDate.'],
    ['two at the same time', '2026-12-29', [vevent(...TUESDAYS), movedOntoIt],
      '2 occurrences of "Point" start on 2026-12-29 10:00. Ask the user to do it in the Twake Calendar web app.'],
    ['no date', 'whenever', [vevent(...TUESDAYS)],
      'Could not parse instanceDate: "whenever". Use natural language (e.g., "Friday", "next Tuesday") or ISO 8601 format.'],
  ])('delete_event refuses a date that names no occurrence, or several: %s', async (_case, instanceDate, events, text) => {
    const { deleteOn } = await open(calendar(PARIS, ...events));
    const before = stored;
    expect(await deleteOn(instanceDate)).toEqual({ isError: true, text });
    expect(stored).toBe(before);
    expect(prompts).toEqual([]);
  });

  it.each([
    ['TZID', 'RECURRENCE-ID;TZID=Europe/Paris:20261229T100000'],
    ['UTC', 'RECURRENCE-ID:20261229T090000Z'],
  ])('delete_event removes an occurrence moved to another day, by that day (RECURRENCE-ID in %s)', async (_form, recurrenceId) => {
    const moved = vevent(recurrenceId, 'DTSTART;TZID=Europe/Paris:20261230T140000', 'DTEND;TZID=Europe/Paris:20261230T150000', 'SUMMARY:Point moved');
    const { deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), moved));
    expect(await agenda()).toEqual(['Point moved: Wed, Dec 30, 2:00 PM - 3:00 PM (Europe/Paris)', 'Point: Tue, Jan 5, 10:00 AM - 11:00 AM (Europe/Paris)']);
    expect(await deleteOn('2026-12-30')).toEqual({ isError: false, text: 'Occurrence deleted: Point moved on 2026-12-30 14:00\n\nThe recurring series continues; only this occurrence was removed.' });
    expect(prompts).toEqual([expect.stringContaining('\nOccurrence: 2026-12-30 14:00\n')]);
    expect(await agenda()).toEqual(['Point: Tue, Jan 5, 10:00 AM - 11:00 AM (Europe/Paris)']);
    expect(stored).toContain('\r\nEXDATE;TZID=Europe/Paris:20261229T100000\r\n');
    expect(stored).not.toContain('RECURRENCE-ID');
  });

  it.each([
    ['TZID', 'RECURRENCE-ID;TZID=Europe/Paris:20261208T100000'],
    ['UTC', 'RECURRENCE-ID:20261208T090000Z'],
    ['no time zone', 'RECURRENCE-ID:20261208T100000'],
  ])('delete_event removes an occurrence moved from weeks away, and does not leave it on its first date (RECURRENCE-ID in %s)', async (_form, recurrenceId) => {
    const moved = vevent(recurrenceId, 'DTSTART;TZID=Europe/Paris:20261231T140000', 'DTEND;TZID=Europe/Paris:20261231T150000', 'SUMMARY:Point moved');
    const { deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), moved));
    const before = await agenda('2026-12-07 to 2027-01-06');
    expect(before).toHaveLength(5);
    expect(await deleteOn('2026-12-31')).toMatchObject({ isError: false });
    expect(await agenda('2026-12-07 to 2027-01-06')).toEqual(before.filter((line) => !line.includes('Point moved')));
    expect(stored).toContain('\r\nEXDATE;TZID=Europe/Paris:20261208T100000\r\n');
  });

  it.each([
    ['SEQUENCE:4', 'SEQUENCE:5'],
    ['CLASS:PUBLIC', 'SEQUENCE:1'],
  ])('delete_event makes a new version of the series, which its attendees and Twake Calendar compare (%s)', async (before, after) => {
    const { deleteOn } = await open(calendar(PARIS, vevent(...TUESDAYS, before, 'LAST-MODIFIED:20260101T000000Z')));
    await deleteOn('2026-12-29');
    for (const line of [after, 'DTSTAMP:20261226T090000Z', 'LAST-MODIFIED:20261226T090000Z']) expect(stored).toContain(`\r\n${line}\r\n`);
  });

  // 02:30 comes twice in Paris on 25 October 2026, and does not exist on 28 March 2027
  it.each([
    ['2026-10-25', 'Oct 25', '2026-10-23 to 2026-10-27', 'EXDATE;TZID=Europe/Paris:20261025T023000'],
    ['2027-03-28', 'Mar 28', '2027-03-26 to 2027-03-30', 'EXDATE;TZID=Europe/Paris:20270328T023000'],
  ])('delete_event excludes an occurrence on the day the clocks change (%s)', async (day, listedAs, when, exdate) => {
    const { deleteOn, agenda } = await open(calendar(PARIS, vevent('DTSTART;TZID=Europe/Paris:20261001T023000', 'DTEND;TZID=Europe/Paris:20261001T024500', 'RRULE:FREQ=DAILY', 'SUMMARY:Night')));
    const others = (await agenda(when)).filter((line) => !line.includes(listedAs));
    expect(others.length).toBeGreaterThan(2);
    expect(await deleteOn(day)).toMatchObject({ isError: false });
    expect(await agenda(when)).toEqual(others);
    expect(stored).toContain(`\r\n${exdate}\r\n`);
  });

  // For some hours around a change of the clocks, ical.js gives a time in UTC the wrong local time: in New York, from the evening before
  it.each([
    ['2026-10-31', 'Sat, Oct 31', '2026-10-28 to 2026-11-04', 'UTC', 'RECURRENCE-ID:20261101T023000Z'],
    ['2026-10-31', 'Sat, Oct 31', '2026-10-28 to 2026-11-04', 'another time zone', 'RECURRENCE-ID;TZID=Europe/Paris:20261101T033000'],
    ['2027-03-13', 'Sat, Mar 13', '2027-03-10 to 2027-03-17', 'UTC', 'RECURRENCE-ID:20270314T033000Z'],
    ['2027-03-13', 'Sat, Mar 13', '2027-03-10 to 2027-03-17', 'another time zone', 'RECURRENCE-ID;TZID=Europe/Paris:20270314T043000'],
  ])('an occurrence already changed is changed again then deleted, the evening before the clocks change (%s, %s, %s, RECURRENCE-ID in %s)', async (day, listedAs, when, _form, recurrenceId) => {
    const at = (name: string, date: string) => `${name};TZID=America/New_York:${date.replaceAll('-', '')}`;
    const evenings = vevent(at('DTSTART', '2026-10-01T223000'), at('DTEND', '2026-10-01T230000'), 'RRULE:FREQ=DAILY', 'SUMMARY:Evening');
    const changed = vevent(recurrenceId, at('DTSTART', `${day}T180000`), at('DTEND', `${day}T183000`), 'SUMMARY:Changed');
    const { changeOn, deleteOn, agenda } = await open(calendar(PARIS, NEW_YORK, evenings, changed), 'America/New_York');
    const before = await agenda(when);
    expect(before.filter((line) => line.includes(listedAs))).toEqual([`Changed: ${listedAs}, 6:00 PM - 6:30 PM (America/New_York)`]);
    expect(await changeOn(day, { title: 'Again' })).toMatchObject({ isError: false });
    expect(await agenda(when)).toEqual(before.map((line) => line.replace('Changed', 'Again')));
    expect(exceptions()).toEqual([expect.arrayContaining([recurrenceId])]);
    expect(await deleteOn(day)).toMatchObject({ isError: false });
    expect(await agenda(when)).toEqual(before.filter((line) => !line.includes('Changed')));
    expect(exceptions()).toEqual([]);
  });

  // Without a time zone, a series is on the clock of this process
  it('delete_event removes an occurrence changed in UTC, of a series without a time zone', async () => {
    const slot = new Date(2026, 11, 29, 10).toISOString().replace(/[-:]|\.000/g, '');
    const changed = vevent(`RECURRENCE-ID:${slot}`, 'DTSTART:20261229T140000', 'DTEND:20261229T150000', 'SUMMARY:Changed');
    const { deleteOn, agenda } = await open(calendar(vevent('DTSTART:20261201T100000', 'DTEND:20261201T110000', 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point'), changed), '');
    const [occurrence, next] = await agenda();
    expect(occurrence).toContain('Changed: Tue, Dec 29, 2:00 PM');
    expect(await deleteOn('2026-12-29')).toMatchObject({ isError: false });
    expect(await agenda()).toEqual([next]);
    expect(stored).toContain('\r\nEXDATE:20261229T100000\r\n');
  });

  it('delete_event removes an occurrence that version 5.2.0 excluded at a wrong time', async () => {
    const { deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS, 'EXDATE;TZID=Europe/Paris:20261229T090000')));
    expect(await agenda()).toHaveLength(2);
    expect(await deleteOn('2026-12-29')).toMatchObject({ isError: false });
    expect(await agenda()).toEqual(['Point: Tue, Jan 5, 10:00 AM - 11:00 AM (Europe/Paris)']);
    expect(stored).toContain('\r\nEXDATE;TZID=Europe/Paris:20261229T100000\r\n');
  });

  it('an occurrence changed, moved then deleted leaves its series as the last deletion alone would', async () => {
    const { changeOn, deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS)));
    const [, next] = await agenda();
    expect(await changeOn('2026-12-29', { title: 'Changed' })).toMatchObject({ isError: false });
    expect(await changeOn('2026-12-29', { start: '2026-12-30T15:00:00+01:00' })).toMatchObject({ isError: false });
    expect(await agenda()).toEqual(['Changed: Wed, Dec 30, 3:00 PM - 4:00 PM (Europe/Paris)', next]);
    expect(await deleteOn('2026-12-30')).toMatchObject({ isError: false });
    expect(await agenda()).toEqual([next]);
    expect(exceptions()).toEqual([]);
    expect(stored.match(/^EXDATE.*$/gm)).toEqual(['EXDATE;TZID=Europe/Paris:20261229T100000']);
  });

  // RFC 5545 lets one exception stand for an occurrence and all the later ones: changed or removed, it would change them too
  it.each(['delete_event', 'update_event'])('%s refuses a series with a change that runs over several occurrences', async (tool) => {
    const onwards = vevent('RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=Europe/Paris:20261229T100000', 'DTSTART;TZID=Europe/Paris:20261229T140000', 'DTEND;TZID=Europe/Paris:20261229T150000', 'SUMMARY:Point');
    const { changeOn, deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), onwards));
    expect(await agenda()).toEqual(['Point: Tue, Dec 29, 2:00 PM - 3:00 PM (Europe/Paris)', 'Point: Tue, Jan 5, 2:00 PM - 3:00 PM (Europe/Paris)']);
    const before = stored;
    expect(await (tool === 'delete_event' ? deleteOn('2026-12-29') : changeOn('2026-12-29', { title: 'x' }))).toEqual({
      isError: true,
      text: '"Point" has a change that applies to an occurrence and all the later ones, which this tool cannot separate. Ask the user to do it in the Twake Calendar web app.',
    });
    expect(stored).toBe(before);
    expect(prompts).toEqual([]);
  });

  it('delete_event removes every exception of an occurrence changed twice', async () => {
    const change = (summary: string) => vevent('RECURRENCE-ID;TZID=Europe/Paris:20261229T100000', 'DTSTART;TZID=Europe/Paris:20261229T100000', 'DTEND;TZID=Europe/Paris:20261229T110000', `SUMMARY:${summary}`);
    const { deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), change('First'), change('Second')));
    expect(await deleteOn('2026-12-29')).toMatchObject({ isError: false });
    expect(await agenda()).toEqual(['Point: Tue, Jan 5, 10:00 AM - 11:00 AM (Europe/Paris)']);
    expect(stored).not.toContain('RECURRENCE-ID');
  });

  // Versions 3.0 to 5.2.0 wrote the times of an occurrence changed alone in UTC, without the "Z": 9:00 for 10:00 in Paris
  describe('changed by version 5.2.0', () => {
    const old = (slot: string, start: string, end: string, summary: string) =>
      vevent(`RECURRENCE-ID:${slot}`, `DTSTART:${start}`, ...(end ? [`DTEND:${end}`] : []), `SUMMARY:${summary}`);
    const OLD = old('20261229T090000', '20261229T090000', '20261229T100000', 'Old');
    // asked for a day alone, they took its noon, where the series has nothing
    const atNoon = (summary: string) => old('20261229T110000', '20261229T110000', '20261229T120000', summary);
    const POINT = 'Point: Tue, Dec 29, 10:00 AM - 11:00 AM (Europe/Paris)';
    const NEXT = 'Point: Tue, Jan 5, 10:00 AM - 11:00 AM (Europe/Paris)';

    it.each([
      ['changed', OLD, ['Old: Tue, Dec 29, 10:00 AM - 11:00 AM (Europe/Paris)', NEXT]],
      ['moved', old('20261229T090000', '20261230T140000', '20261230T150000', 'Old'), ['Old: Wed, Dec 30, 3:00 PM - 4:00 PM (Europe/Paris)', NEXT]],
      ['without an end', old('20261229T090000', '20261229T090000', '', 'Old'), ['Old: Tue, Dec 29, 10:00 AM - 10:00 AM (Europe/Paris)', NEXT]],
      ['left next to the one of the series', atNoon('Old'), [POINT, 'Old: Tue, Dec 29, 12:00 PM - 1:00 PM (Europe/Paris)', NEXT]],
    ])('is listed at its time: %s', async (_case, changed, listed) => {
      const { agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), changed));
      expect(await agenda()).toEqual(listed);
    });

    it('update_event changes it again and gives it its time zone, but leaves the others as they are', async () => {
      const other = old('20270105T090000', '20270105T140000', '20270105T150000', 'Other');
      const { changeOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), OLD, other));
      const [, otherListed] = await agenda();
      expect(await changeOn('2026-12-29', { location: 'Room 2' })).toMatchObject({ isError: false });
      expect(await agenda()).toEqual(['Old: Tue, Dec 29, 10:00 AM - 11:00 AM (Europe/Paris)', otherListed]);
      expect(exceptions()[0]).toEqual(expect.arrayContaining([
        'RECURRENCE-ID;TZID=Europe/Paris:20261229T100000', 'DTSTART:20261229T090000Z', 'DTEND:20261229T100000Z', 'SUMMARY:Old', 'LOCATION:Room 2',
      ]));
      expect(stored).toContain(other.join('\r\n'));
    });

    it('delete_event removes it, and the one of the series it stands for', async () => {
      const { deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), OLD));
      expect(await deleteOn('2026-12-29')).toMatchObject({ isError: false });
      expect(await agenda()).toEqual([NEXT]);
      expect(exceptions()).toEqual([]);
      expect(stored).toContain('\r\nEXDATE;TZID=Europe/Paris:20261229T100000\r\n');
    });

    it('delete_event removes alone one that was left next to the occurrence of the series', async () => {
      const { deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), atNoon('Old')));
      expect(await deleteOn('2026-12-29 12:00')).toMatchObject({ isError: false });
      expect(await agenda()).toEqual([POINT, NEXT]);
      expect(stored).not.toContain('EXDATE');
    });

    it('is the last one asked for, when it was left there twice', async () => {
      const { changeOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), atNoon('First'), atNoon('Second')));
      const listed = [POINT, 'Second: Tue, Dec 29, 12:00 PM - 1:00 PM (Europe/Paris)', NEXT];
      expect(await agenda()).toEqual(listed);
      expect(await changeOn('2026-12-29 12:00', { location: 'Room 2' })).toMatchObject({ isError: false });
      expect(await agenda()).toEqual(listed);
      expect(exceptions()).toEqual([expect.arrayContaining(['SUMMARY:Second', 'LOCATION:Room 2'])]);
    });

    it.each([
      ['a whole day', 'RECURRENCE-ID:20261229T100000', 'DTSTART;VALUE=DATE:20261229', 'DTEND;VALUE=DATE:20261230'],
      ['a time zone the file does not define', 'RECURRENCE-ID;TZID=Somewhere:20261229T100000', 'DTSTART;TZID=Somewhere:20261229T140000', 'DTEND;TZID=Somewhere:20261229T150000'],
    ])('is not mistaken for one that another client changed: %s', async (_case, ...lines) => {
      const { deleteOn, agenda } = await open(calendar(PARIS, vevent(...TUESDAYS), vevent(...lines, 'SUMMARY:Other')));
      expect(await agenda()).toEqual([expect.stringContaining('Other: Tue, Dec 29'), NEXT]);
      expect(await deleteOn('2026-12-29')).toMatchObject({ isError: false });
      expect(await agenda()).toEqual([NEXT]);
    });

    it('is changed again then deleted, the evening before the clocks change', async () => {
      const evenings = vevent('DTSTART;TZID=America/New_York:20261001T223000', 'DTEND;TZID=America/New_York:20261001T230000', 'RRULE:FREQ=DAILY', 'SUMMARY:Evening');
      const { changeOn, deleteOn, agenda } = await open(calendar(NEW_YORK, evenings, old('20261101T023000', '20261101T023000', '20261101T030000', 'Old')), 'America/New_York');
      const before = await agenda('2026-10-28 to 2026-11-04');
      expect(before.filter((line) => line.includes('Sat, Oct 31'))).toEqual(['Old: Sat, Oct 31, 10:30 PM - 11:00 PM (America/New_York)']);
      expect(await changeOn('2026-10-31', { title: 'Again' })).toMatchObject({ isError: false });
      expect(await agenda('2026-10-28 to 2026-11-04')).toEqual(before.map((line) => line.replace('Old', 'Again')));
      expect(await deleteOn('2026-10-31')).toMatchObject({ isError: false });
      expect(await agenda('2026-10-28 to 2026-11-04')).toEqual(before.filter((line) => !line.includes('Old')));
    });

    // There, no "Z" was missing
    it('keeps its times in a series without a time zone', async () => {
      const { changeOn, agenda } = await open(calendar(vevent('DTSTART:20261201T090000', 'DTEND:20261201T100000', 'RRULE:FREQ=WEEKLY', 'SUMMARY:Point'), OLD), '');
      const listed = await agenda();
      expect(listed[0]).toContain('Old: Tue, Dec 29, 9:00 AM - 10:00 AM');
      expect(await changeOn('2026-12-29', { location: 'Room 2' })).toMatchObject({ isError: false });
      expect(await agenda()).toEqual(listed);
      expect(exceptions()).toEqual([expect.arrayContaining(['RECURRENCE-ID:20261229T090000', 'DTSTART:20261229T090000', 'DTEND:20261229T100000'])]);
    });
  });
});
