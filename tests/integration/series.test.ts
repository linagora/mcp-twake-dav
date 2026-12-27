/**
 * A whole series, created or moved: it stays at its time on the clock of the user when the clocks change, and what
 * was deleted or changed alone moves with it.
 */

import { describe, expect, it } from 'vitest';
import { calendar, NEW_YORK, PARIS, useAgenda, vevent } from '../helpers/agenda.js';

// Saturday 26 December 2026 at 10:00 in Paris
const held = useAgenda(new Date('2026-12-26T09:00:00Z'));

/** The second Tuesday of January */
const POINT = { title: 'Point', start: '2027-01-12T10:00:00+01:00', end: '2027-01-12T11:00:00+01:00' };

/** An event refused with this reason, without asking the user */
async function refuses(event: Record<string, unknown>, why: string): Promise<void> {
  const { call } = await held.open('');
  expect(await call('create_event', event)).toEqual({ isError: true, text: expect.stringContaining(why) });
  expect(held.prompts).toEqual([]);
  expect(held.stored).toBe('');
}

describe('create_event', () => {
  // The clocks go forward on 28 March 2027 in Paris
  it('keeps the time of a series when the clocks change', async () => {
    const { call, agenda } = await held.open('');
    expect(await call('create_event', { title: 'Point', start: '2027-03-16T10:00:00+01:00', end: '2027-03-16T11:00:00+01:00', recurrence: 'FREQ=WEEKLY' }))
      .toMatchObject({ isError: false });
    expect(await agenda('2027-03-22 to 2027-04-07')).toEqual([
      'Point: Tue, Mar 23, 10:00 AM - 11:00 AM (Europe/Paris)',
      'Point: Tue, Mar 30, 10:00 AM - 11:00 AM (Europe/Paris)',
      'Point: Tue, Apr 6, 10:00 AM - 11:00 AM (Europe/Paris)',
    ]);
  });

  // In UTC, Monday at 8:00 in Tokyo is on Sunday, and Monday at 20:00 in New York on Tuesday
  it.each([
    ['Asia/Tokyo', '2027-01-04T08:00:00+09:00', 'Point: Mon, Jan 11, 8:00 AM - 9:00 AM (Asia/Tokyo)'],
    ['America/New_York', '2027-01-04T20:00:00-05:00', 'Point: Mon, Jan 11, 8:00 PM - 9:00 PM (America/New_York)'],
  ])('repeats a series on the day of the user, in %s', async (timeZone, start, next) => {
    const { call, agenda } = await held.open('', timeZone);
    await call('create_event', { title: 'Point', start, end: new Date(Date.parse(start) + 3_600_000).toISOString(), recurrence: 'FREQ=WEEKLY;BYDAY=MO' });
    expect(await agenda('2027-01-09 to 2027-01-14')).toEqual([next]);
  });

  // Its last day or its last time is given on the clock of the user, while RFC 5545 wants UTC in the file
  it.each([
    ['Europe/Paris', '+01:00', '20270119', '20270119T225959Z'],
    ['Europe/Paris', '+01:00', '20270119T100000', '20270119T090000Z'],
    ['Europe/Paris', '+01:00', '20270119T090000Z', '20270119T090000Z'],
    ['America/New_York', '-05:00', '20270119', '20270120T045959Z'],
    ['America/New_York', '-05:00', '20270119T100000', '20270119T150000Z'],
    ['UTC', 'Z', '20270119', '20270119T235959Z'],
  ])('repeats a series until its last time, in %s (%s) with UNTIL=%s', async (timeZone, offset, until, written) => {
    const { call, agenda } = await held.open('', timeZone);
    await call('create_event', { title: 'Point', start: `2027-01-05T10:00:00${offset}`, end: `2027-01-05T11:00:00${offset}`, recurrence: `FREQ=WEEKLY;UNTIL=${until}` });
    expect(await agenda('2027-01-04 to 2027-02-28')).toEqual([5, 12, 19].map((day) => `Point: Tue, Jan ${day}, 10:00 AM - 11:00 AM (${timeZone})`));
    expect(held.vevents()[0]).toContain(`RRULE:FREQ=WEEKLY;UNTIL=${written}`);
  });

  it('leaves the end of a series on whole days a date', async () => {
    const { call } = await held.open('');
    await call('create_event', { title: 'Congé', start: '2027-01-05', end: '2027-01-06', allDay: true, recurrence: 'FREQ=WEEKLY;UNTIL=20270119' });
    expect(held.vevents()[0]).toContain('RRULE:FREQ=WEEKLY;UNTIL=20270119');
  });

  it.each([
    'FREQ=WEEKLY;UNTIL=20270119T225959Z',
    'FREQ=WEEKLY;UNTIL=20270119T235959',
    'FREQ=WEEKLY;BYHOUR=10',
    'FREQ=HOURLY;COUNT=3',
  ])('refuses a time in the rule of whole days: %s', (recurrence) =>
    refuses({ title: 'Congé', start: '2027-01-05', end: '2027-01-06', allDay: true, recurrence }, 'whole days have no time'));

  // A model writes a rule as it is in a file, with its name, or as it writes a date
  it.each([
    ['RRULE:FREQ=DAILY;COUNT=3', 'FREQ=DAILY;COUNT=3'],
    ['FREQ=DAILY; COUNT=3', 'FREQ=DAILY;COUNT=3'],
    ['rrule: freq=daily;count=3;', 'FREQ=DAILY;COUNT=3'],
    ['FREQ=DAILY;UNTIL=2027-01-14', 'FREQ=DAILY;UNTIL=20270114'],
    ['FREQ=DAILY;UNTIL=2027-01-14T23:59:59', 'FREQ=DAILY;UNTIL=20270114T235959'],
    ['FREQ=DAILY;UNTIL=2027-01-14T09:00:00Z', 'FREQ=DAILY;UNTIL=20270114T090000Z'],
    ['FREQ=DAILY;INTERVAL=1;COUNT=3;WKST=MO', 'FREQ=DAILY;INTERVAL=1;COUNT=3;WKST=MO'],
    ['FREQ=DAILY;COUNT=03;BYHOUR=10;BYMINUTE=00', 'FREQ=DAILY;COUNT=3;BYHOUR=10;BYMINUTE=0'],
  ])('understands the rule %s', async (recurrence, understood) => {
    const { call, agenda } = await held.open('');
    expect(await call('create_event', { ...POINT, recurrence }))
      .toMatchObject({ isError: false, text: expect.stringContaining(`\nRecurrence: ${understood}\n`) });
    expect(held.prompts).toEqual([expect.stringContaining(`\nRepeats: ${understood}\n`)]);
    expect(await agenda('2027-01-01 to 2027-02-28')).toEqual(['Tue, Jan 12', 'Wed, Jan 13', 'Thu, Jan 14'].map((day) => `Point: ${day}, 10:00 AM - 11:00 AM (Europe/Paris)`));
  });

  // ical.js gives them in the order of the rule
  it('puts the times of a rule in order', async () => {
    const { call, agenda } = await held.open('');
    await call('create_event', { title: 'Point', start: '2027-01-12T10:00:00+01:00', end: '2027-01-12T10:30:00+01:00', recurrence: 'FREQ=DAILY;COUNT=5;BYHOUR=14,10;BYMINUTE=30,0' });
    expect(await agenda('2027-01-12 to 2027-01-20')).toEqual([
      'Tue, Jan 12, 10:00 AM - 10:30 AM', 'Tue, Jan 12, 10:30 AM - 11:00 AM', 'Tue, Jan 12, 2:00 PM - 2:30 PM', 'Tue, Jan 12, 2:30 PM - 3:00 PM', 'Wed, Jan 13, 10:00 AM - 10:30 AM',
    ].map((time) => `Point: ${time} (Europe/Paris)`));
  });

  it.each([
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH',
    'FREQ=MONTHLY;BYDAY=2TU',
    'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2',
    'FREQ=MONTHLY;BYMONTHDAY=12,-1',
    'FREQ=MONTHLY;BYDAY=TU;BYMONTHDAY=12,13',
    'FREQ=YEARLY;BYMONTH=1,7;BYMONTHDAY=12,31',
    'FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=12,-1',
    'FREQ=YEARLY;BYMONTH=1,10,11;BYDAY=2TU',
    'FREQ=YEARLY;BYMONTH=1;BYDAY=TU;BYSETPOS=2',
    'FREQ=HOURLY;INTERVAL=2;BYDAY=TU',
  ])('writes the rule %s as it is', async (recurrence) => {
    const { call } = await held.open('');
    await call('create_event', { ...POINT, recurrence });
    expect(held.vevents()[0]).toContain(`RRULE:${recurrence}`);
  });

  it('repeats an event on the last day of February', async () => {
    const { call, agenda } = await held.open('');
    await call('create_event', { title: 'Bilan', start: '2027-02-28T10:00:00+01:00', end: '2027-02-28T11:00:00+01:00', recurrence: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1' });
    expect(await agenda('2028-02-01 to 2028-03-15')).toEqual(['Bilan: Tue, Feb 29, 10:00 AM - 11:00 AM (Europe/Paris)']);
  });

  it('creates an event that does not repeat when the rule is empty', async () => {
    const { call, agenda } = await held.open('');
    expect(await call('create_event', { ...POINT, recurrence: ' ' }))
      .toEqual({ isError: false, text: expect.not.stringContaining('Recurrence') });
    expect(held.prompts).toEqual([expect.not.stringContaining('Repeats')]);
    expect(await agenda('2027-01-01 to 2027-02-28')).toEqual(['Point: Tue, Jan 12, 10:00 AM - 11:00 AM (Europe/Paris)']);
  });

  // ical.js leaves out or changes what it does not know in a rule: the event would be on other dates, or on none
  it.each([
    ['every day', '"EVERYDAY"'],
    ['FREQ=EVERYDAY', '"FREQ=EVERYDAY"'],
    ['FREQ=DAILY;TIMES=3', '"TIMES=3"'],
    ['FREQ=DAILY;COUNT=0', '"COUNT=0"'],
    ['FREQ=DAILY;COUNT=-2', '"COUNT=-2"'],
    ['FREQ=DAILY;COUNT=2.5', '"COUNT=2.5"'],
    ['FREQ=DAILY;UNTIL=20270230', '"UNTIL=20270230"'],
    ['FREQ=DAILY;UNTIL=16/01/2027', '"UNTIL=16/01/2027"'],
    ['FREQ=DAILY;UNTIL=2027-01-16T23:59:59+01:00', '"UNTIL=20270116T235959+0100"'],
    ['FREQ=WEEKLY;BYDAY=TUESDAY', '"BYDAY=TUESDAY"'],
    ['COUNT=3', 'no FREQ'],
    ['FREQ=WEEKLY;BYDAY=TU;BYDAY=TH', 'BYDAY twice'],
    ['FREQ=DAILY;COUNT=3;UNTIL=20270116', 'COUNT and UNTIL'],
    // Every Tuesday for ical.js, and the second one
    ['FREQ=YEARLY;BYWEEKNO=2;BYDAY=TU', 'BYWEEKNO'],
    ['FREQ=WEEKLY;BYDAY=2TU', 'FREQ=MONTHLY or FREQ=YEARLY'],
    ['FREQ=YEARLY;BYDAY=12TU', 'one digit'],
    // On the first of the month too
    ['FREQ=MONTHLY;BYDAY=2TU;BYMONTHDAY=12', 'without BYMONTHDAY'],
    // Once a year instead of every month, in February too, and once less than COUNT when it does not start in the first month
    ['FREQ=YEARLY;BYMONTHDAY=12', 'every month'],
    ['FREQ=MONTHLY;INTERVAL=2;BYMONTH=1,2,3;BYMONTHDAY=12', 'every month'],
    ['FREQ=MONTHLY;BYMONTH=1,4,7,10;COUNT=4', 'every month'],
    // At 10:00 alone, on the first of the month at 10:30 too, at 11:00 too, and once less than COUNT
    ['FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=12;BYHOUR=10,17', 'several times a day'],
    ['FREQ=MONTHLY;BYDAY=TU;BYMINUTE=0,30', 'several times a day'],
    ['FREQ=HOURLY;INTERVAL=2;BYHOUR=10,11,12', 'several times a day'],
    ['FREQ=HOURLY;BYHOUR=8,9,10;COUNT=4', 'several times a day'],
    // On the 12th alone, on 29 January the second year, on the 12th alone the first one, never on that day, and only from 2028
    ['FREQ=DAILY;BYMONTHDAY=12,-1', 'negative BYMONTHDAY'],
    ['FREQ=YEARLY;BYMONTH=1,2;BYMONTHDAY=12,-1', 'negative BYMONTHDAY'],
    ['FREQ=YEARLY;BYMONTH=1;BYDAY=TU;BYMONTHDAY=12,-6', 'negative BYMONTHDAY'],
    ['FREQ=MONTHLY;INTERVAL=3;BYDAY=TU;BYMONTHDAY=-20', 'negative BYMONTHDAY'],
    ['FREQ=YEARLY;INTERVAL=2;BYMONTH=1;BYMONTHDAY=12,-1', 'negative BYMONTHDAY'],
    // On each of the days, whatever their position
    ['FREQ=WEEKLY;BYDAY=TU,TH;BYSETPOS=1', 'BYSETPOS needs'],
    ['FREQ=MONTHLY;BYMONTHDAY=12,13;BYSETPOS=1', 'BYSETPOS needs'],
    ['FREQ=MONTHLY;BYDAY=TU;BYMONTHDAY=12,13;BYSETPOS=1', 'no BYMONTHDAY'],
    ['FREQ=YEARLY;BYMONTH=1,2;BYDAY=TU;BYSETPOS=2', 'BYSETPOS needs'],
    // Before the start, on 12 January 2027
    ['FREQ=DAILY;UNTIL=20270111', 'ends before the event starts, on 2027-01-12T10:00:00. Please use a later UNTIL.'],
  ])('refuses the rule %s, without asking the user', (recurrence, why) => refuses({ ...POINT, recurrence }, why));

  // Calendars do not agree on the first occurrence then: the start, which was approved, or the first date of the rule
  it.each([
    ['2027-01-12T10:00:00+01:00', 'FREQ=WEEKLY;BYDAY=MO', '2027-01-18T10:00:00'],
    ['2027-01-12T10:00:00+01:00', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;COUNT=1', '2027-01-18T10:00:00'],
    ['2027-01-16T10:00:00+01:00', 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', '2027-01-18T10:00:00'],
    ['2027-01-12T10:00:00+01:00', 'FREQ=DAILY;INTERVAL=7;BYDAY=MO;BYHOUR=9', '2027-01-18T09:00:00'], // every 7 days from a Tuesday is never a Monday
    ['2027-01-05T10:00:00+01:00', 'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2', '2027-01-12T10:00:00'], // the first Tuesday
    ['2027-01-12T10:00:00+01:00', 'FREQ=MONTHLY;BYMONTHDAY=-1', '2027-01-31T10:00:00'],
    ['2027-02-01T10:00:00+01:00', 'FREQ=MONTHLY;INTERVAL=24;BYDAY=5MO', '2027-03-29T10:00:00'], // no February of an odd year has a fifth Monday
    ['2027-03-01T10:00:00+01:00', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', '2028-02-29T10:00:00'],
  ])('refuses a series that starts on %s when it is not a date of %s, and gives the next one: %s', (start, recurrence, next) =>
    refuses({ ...POINT, start, end: new Date(Date.parse(start) + 3_600_000).toISOString(), recurrence }, `${start.slice(0, 19)} is not a date of ${recurrence}. The next one is ${next}.`));

  it.each([
    ['FREQ=WEEKLY;BYDAY=MO;UNTIL=20270117', '2027-01-12T10:00:00 is not a date of FREQ=WEEKLY;BYDAY=MO;UNTIL=20270117, and no date was found after it.'],
    ['FREQ=MONTHLY;INTERVAL=100;BYDAY=TU;BYSETPOS=6', '2027-01-12T10:00:00 is not a date of FREQ=MONTHLY;INTERVAL=100;BYDAY=TU;BYSETPOS=6, and no date was found after it.'],
    ['FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', 'Please use another rule'],
  ])('refuses a series that has no date: %s', (recurrence, why) => refuses({ ...POINT, recurrence }, why));

  // ical.js would take 31 June for 1 July, and 29 February for 1 March when the year is not a leap one
  it.each([
    ['2027-03-31T10:00:00+02:00', 'FREQ=YEARLY;BYMONTH=3,6,9,12', 'no 31 in month 6. For the last day of a month, please use BYMONTHDAY=-1, with FREQ=YEARLY and one BYMONTH, or with FREQ=MONTHLY, and INTERVAL=3 for quarters.'],
    ['2027-03-31T10:00:00+02:00', 'FREQ=YEARLY;BYMONTH=3,6;BYMONTHDAY=1,31', 'no 31 in month 6'],
    ['2028-02-29T10:00:00+01:00', 'FREQ=YEARLY', 'no 29 in month 2, except in leap years. For the last day of a month, please use BYMONTHDAY=-1'],
    ['2028-02-29T10:00:00+01:00', 'FREQ=YEARLY;BYMONTH=2', 'no 29 in month 2, except in leap years'],
    ['2027-02-15T10:00:00+01:00', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=15,29', 'no 29 in month 2, except in leap years'],
    ['2027-01-29T10:00:00+01:00', 'FREQ=YEARLY;BYMONTH=1,2', 'no 29 in month 2, except in leap years'],
  ])('refuses a series that starts on %s, with %s: there is %s', (start, recurrence, why) =>
    refuses({ ...POINT, start, end: new Date(Date.parse(start) + 3_600_000).toISOString(), recurrence }, why));

  it('repeats an event on the 60th day of the year', async () => {
    const { call, agenda } = await held.open('');
    await call('create_event', { title: 'Point', start: '2028-02-29T10:00:00+01:00', end: '2028-02-29T11:00:00+01:00', recurrence: 'FREQ=YEARLY;BYYEARDAY=60' });
    expect(await agenda('2029-02-15 to 2029-03-15')).toEqual(['Point: Thu, Mar 1, 10:00 AM - 11:00 AM (Europe/Paris)']);
  });

  it('repeats an event on 29 February in leap years alone', async () => {
    const { call, agenda } = await held.open('');
    await call('create_event', { title: 'Point', start: '2028-02-29T10:00:00+01:00', end: '2028-02-29T11:00:00+01:00', recurrence: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29' });
    expect(await agenda('2029-02-01 to 2029-03-31')).toEqual([]);
    expect(await agenda('2032-02-01 to 2032-03-31')).toEqual(['Point: Sun, Feb 29, 10:00 AM - 11:00 AM (Europe/Paris)']);
  });

  it.each(['UTC', 'Etc/UTC', 'GMT'])('leaves a series in UTC when it is the time zone of the user: %s', async (timeZone) => {
    const { call } = await held.open('', timeZone);
    await call('create_event', { title: 'Point', start: '2027-01-05T10:00:00Z', end: '2027-01-05T11:00:00Z', recurrence: 'FREQ=WEEKLY' });
    expect(held.vevents()[0]).toContain('DTSTART:20270105T100000Z');
    expect(held.stored).not.toContain('VTIMEZONE');
  });

  // On the eve or the day of a change of the clocks, the offset in the zone is not the one ical.js reads
  it.each([
    ['Europe/Paris', '2027-03-28T03:30:00+02:00', '20270328T033000'],
    ['Europe/Paris', '2027-10-31T02:30:00+02:00', '20271031T023000'],
    ['America/New_York', '2027-03-13T21:00:00-05:00', '20270313T210000'],
    ['America/New_York', '2027-03-14T01:30:00-05:00', '20270314T013000'],
    ['America/New_York', '2027-11-07T00:30:00-04:00', '20271107T003000'],
    ['Pacific/Auckland', '2027-09-26T09:00:00+13:00', '20270926T090000'],
    ['Pacific/Auckland', '2027-04-04T09:00:00+12:00', '20270404T090000'],
  ])('starts a series near a change of the clocks at its time, in %s on %s', async (timeZone, start, local) => {
    const { call } = await held.open('', timeZone);
    await call('create_event', { title: 'Point', start, end: new Date(Date.parse(start) + 3_600_000).toISOString(), recurrence: 'FREQ=WEEKLY' });
    expect(held.vevents()[0]).toContain(`DTSTART;TZID=${timeZone}:${local}`);
  });

  const observance = (kind: string, start: string, from: string, to: string, ...rule: string[]) =>
    [`BEGIN:${kind}`, `DTSTART:${start}`, `TZOFFSETFROM:${from}`, `TZOFFSETTO:${to}`, ...rule, `END:${kind}`];
  it.each([
    ['Europe/Paris', [
      ...observance('DAYLIGHT', '19700329T020000', '+0100', '+0200', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU'),
      ...observance('STANDARD', '19701025T030000', '+0200', '+0100', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU'),
    ]],
    ['America/New_York', [
      ...observance('DAYLIGHT', '19700308T020000', '-0500', '-0400', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU'),
      ...observance('STANDARD', '19701101T020000', '-0400', '-0500', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU'),
    ]],
    ['Asia/Tokyo', observance('STANDARD', '19700101T000000', '+0900', '+0900')],
  ])('defines %s in the file of a series, as Twake Calendar does', async (timeZone, observances) => {
    const { call } = await held.open('', timeZone);
    await call('create_event', { title: 'Point', start: '2027-01-05T09:00:00Z', end: '2027-01-05T10:00:00Z', recurrence: 'FREQ=WEEKLY' });
    expect(held.stored).toContain(['', 'BEGIN:VTIMEZONE', `TZID:${timeZone}`, ...observances, 'END:VTIMEZONE', 'BEGIN:VEVENT', ''].join('\r\n'));
  });

  // The clocks change by half an hour on Lord Howe, on dates that no yearly rule gives in Cairo, and never in Tokyo
  it.each([
    ['Europe/Paris', '+01:00'], ['Europe/London', 'Z'], ['America/New_York', '-05:00'], ['America/Santiago', '-03:00'], ['Asia/Jerusalem', '+02:00'],
    ['Africa/Cairo', '+02:00'], ['Asia/Tokyo', '+09:00'], ['Asia/Kathmandu', '+05:45'], ['Australia/Lord_Howe', '+11:00'], ['Pacific/Auckland', '+13:00'],
  ])('keeps the time of a series all year long in %s', async (timeZone, offset) => {
    const { call, agenda } = await held.open('', timeZone);
    await call('create_event', { title: 'Point', start: `2027-01-05T10:00:00${offset}`, end: `2027-01-05T11:00:00${offset}`, recurrence: 'FREQ=WEEKLY' });
    expect(held.vevents()[0]).toEqual(expect.arrayContaining([`DTSTART;TZID=${timeZone}:20270105T100000`, `DTEND;TZID=${timeZone}:20270105T110000`]));
    for (const when of ['2027-02-01 to 2027-04-30', '2027-09-01 to 2027-11-30', '2036-02-01 to 2036-04-30', '2036-09-01 to 2036-11-30']) {
      const listed = await agenda(when);
      expect(listed.length).toBeGreaterThan(11);
      expect(listed.filter((line) => !line.endsWith(`, 10:00 AM - 11:00 AM (${timeZone})`))).toEqual([]);
    }
  });
});

describe('update_event', () => {
  /** Every Tuesday from 1 December 2026, from 10:00 to 11:00 in Paris */
  const TUESDAYS = ['SUMMARY:Point', 'DTSTART;TZID=Europe/Paris:20261201T100000', 'DTEND;TZID=Europe/Paris:20261201T110000', 'RRULE:FREQ=WEEKLY'];
  /** Where each event of the file starts and ends */
  const spans = () => held.vevents().map((lines) => lines.filter((line) => /^(DTSTART|DTEND|DURATION)/.test(line)));

  it('moves a series on its own clock, without the occurrences that were deleted', async () => {
    const { call, agenda } = await held.open(calendar(PARIS, vevent(...TUESDAYS, 'EXDATE;TZID=Europe/Paris:20270323T100000')));
    expect(await call('update_event', { uid: 'point', start: '2026-12-01T11:00:00+01:00', end: '2026-12-01T12:00:00+01:00' })).toMatchObject({ isError: false });
    expect(await agenda('2027-03-15 to 2027-04-07')).toEqual([
      'Point: Tue, Mar 16, 11:00 AM - 12:00 PM (Europe/Paris)',
      'Point: Tue, Mar 30, 11:00 AM - 12:00 PM (Europe/Paris)',
      'Point: Tue, Apr 6, 11:00 AM - 12:00 PM (Europe/Paris)',
    ]);
  });

  // The tools list the occurrences to come, not the first one
  it.each(['2026-12-01T11:00:00+01:00', '2026-12-29T11:00:00+01:00', '2027-04-06T11:00:00+02:00'])('moves a whole series by any of its occurrences: %s', async (start) => {
    const { call, agenda } = await held.open(calendar(PARIS, vevent(...TUESDAYS)));
    await call('update_event', { uid: 'point', start, end: new Date(Date.parse(start) + 3_600_000).toISOString() });
    expect(await agenda('2026-11-20 to 2027-01-06')).toEqual(
      ['Dec 1', 'Dec 8', 'Dec 15', 'Dec 22', 'Dec 29', 'Jan 5'].map((day) => `Point: Tue, ${day}, 11:00 AM - 12:00 PM (Europe/Paris)`),
    );
  });

  // Daily, the next occurrence may be closer. In New York, the one of the 29th at 2:00 in Paris is on the 28th at 20:00
  it.each([
    ['Europe/Paris', ['100000', '110000'], { start: '2026-12-29T23:00:00+01:00' }, ['20261201T230000', '20261202T000000']],
    ['Europe/Paris', ['100000', '110000'], { end: '2026-12-29T23:30:00+01:00' }, ['20261201T100000', '20261201T233000']],
    ['America/New_York', ['200000', '210000'], { start: '2026-12-29T23:00:00+01:00' }, ['20261202T170000', '20261202T180000']],
  ])('gives the new times to the occurrence of that day for the user: in %s at %o, %o', async (zone, [from, to], times, [start, end]) => {
    const { call } = await held.open(calendar(
      PARIS, NEW_YORK, vevent('SUMMARY:Point', `DTSTART;TZID=${zone}:20261201T${from}`, `DTEND;TZID=${zone}:20261201T${to}`, 'RRULE:FREQ=DAILY'),
    ));
    await call('update_event', { uid: 'point', ...times });
    expect(spans()).toEqual([[`DTSTART;TZID=${zone}:${start}`, `DTEND;TZID=${zone}:${end}`]]);
  });

  // Every Tuesday, on 1, 8 and 15 December only
  it.each([
    ['2026-12-16T10:00:00+01:00', '20261202T100000'],
    ['2026-12-20T10:00:00+01:00', '20261206T100000'],
    ['2026-11-30T10:00:00+01:00', '20261130T100000'],
    ['2026-11-24T10:00:00+01:00', '20261124T100000'],
  ])('moves a series by its first or its last occurrence: %s', async (start, first) => {
    const { call } = await held.open(calendar(PARIS, vevent(...TUESDAYS.slice(0, 3), 'RRULE:FREQ=WEEKLY;COUNT=3')));
    await call('update_event', { uid: 'point', start });
    expect(held.vevents()[0]).toContain(`DTSTART;TZID=Europe/Paris:${first}`);
  });

  // Every Tuesday from 5 January 2027: Sunday the 10th is closer to the second one, on the 12th
  it('starts a series to come when the user says', async () => {
    const { call } = await held.open(calendar(PARIS, vevent('SUMMARY:Point', 'DTSTART;TZID=Europe/Paris:20270105T100000', 'DTEND;TZID=Europe/Paris:20270105T110000', 'RRULE:FREQ=WEEKLY')));
    await call('update_event', { uid: 'point', start: '2027-01-10T10:00:00+01:00' });
    expect(spans()).toEqual([['DTSTART;TZID=Europe/Paris:20270110T100000', 'DTEND;TZID=Europe/Paris:20270110T110000']]);
  });

  const COUNTED = [...TUESDAYS.slice(0, 3), 'RRULE:FREQ=WEEKLY;COUNT=3'];
  it.each([
    [COUNTED, { start: '2026-12-22T10:00:00+01:00' }, '2026-12-22 10:00', '2026-12-15 10:00'],
    [COUNTED, { end: '2027-03-30T14:00:00+02:00' }, '2027-03-30 14:00', '2026-12-15 10:00'],
    [['SUMMARY:Point', 'DTSTART;VALUE=DATE:20261201', 'RRULE:FREQ=WEEKLY;COUNT=3'], { end: '2026-12-30' }, '2026-12-29', '2026-12-15'],
    // a week earlier, the occurrence deleted would be the one of the 1st, and the last one would be on the 8th
    [[...COUNTED, 'EXDATE;TZID=Europe/Paris:20261208T100000'], { start: '2026-11-24T10:00:00+01:00' }, '2026-11-24 10:00', '2026-12-01 10:00'],
    [[...TUESDAYS.slice(0, 3), 'RRULE:FREQ=WEEKLY;UNTIL=20261215T090000Z'], { start: '2026-11-24T10:00:00+01:00' }, '2026-11-24 10:00', '2026-12-01 10:00'],
  ])('does not move a series that has no occurrence near the new times: %o, %o', async (lines, times, asked, closest) => {
    const { call } = await held.open(calendar(PARIS, vevent(...lines)));
    const before = held.stored;
    expect(await call('update_event', { uid: 'point', ...times })).toEqual({
      isError: true,
      text: `No occurrence of "Point" is near ${asked}. The closest: ${closest}. Call again with the new times of an occurrence: the others move as it does.`,
    });
    expect([held.stored, held.prompts]).toEqual([before, []]);
  });

  it.each([
    [{ start: '2026-12-29T14:00:00+01:00' }, '140000', '150000'],
    [{ end: '2026-12-29T11:30:00+01:00' }, '100000', '113000'],
    [{ start: '2026-12-29T09:30:00+01:00', end: '2026-12-29T11:30:00+01:00' }, '093000', '113000'],
  ])('moves a series as long as before, unless it is given another end: %o', async (times, start, end) => {
    const { call } = await held.open(calendar(PARIS, vevent(...TUESDAYS)));
    expect(await call('update_event', { uid: 'point', ...times })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toEqual(expect.arrayContaining([`DTSTART;TZID=Europe/Paris:20261201T${start}`, `DTEND;TZID=Europe/Paris:20261201T${end}`]));
  });

  // From Monday to Friday: Friday 1 January is closer to the next Monday than to the one before
  it('moves a series by the start of an occurrence, not by the day it ends', async () => {
    const { call } = await held.open(calendar(
      PARIS, vevent('SUMMARY:Point', 'DTSTART;TZID=Europe/Paris:20261130T090000', 'DTEND;TZID=Europe/Paris:20261204T170000', 'RRULE:FREQ=WEEKLY'),
    ));
    await call('update_event', { uid: 'point', start: '2027-01-01T09:00:00+01:00' });
    expect(spans()).toEqual([['DTSTART;TZID=Europe/Paris:20261127T090000', 'DTEND;TZID=Europe/Paris:20261201T170000']]);
  });

  // Every night, then every week from Monday to Friday, or from a Friday to come until Sunday
  it.each([
    ['DAILY', ['20261201T230000', '20261202T070000'], '2026-12-30T07:30:00+01:00', '20261202T073000'],
    ['DAILY', ['20261201T230000', '20261202T070000'], '2026-12-29T23:30:00+01:00', '20261201T233000'],
    ['WEEKLY', ['20261130T090000', '20261204T170000'], '2027-01-02T17:00:00+01:00', '20261205T170000'],
    ['WEEKLY', ['20261130T090000', '20261204T170000'], '2026-12-28T12:00:00+01:00', '20261130T120000'],
    ['WEEKLY', ['20270108T090000', '20270110T170000'], '2027-01-16T17:00:00+01:00', '20270109T170000'],
  ])('gives a new end to the occurrence it is closest to: %s from %o, to %s', async (freq, [from, to], end, moved) => {
    const { call } = await held.open(calendar(
      PARIS, vevent('SUMMARY:Point', `DTSTART;TZID=Europe/Paris:${from}`, `DTEND;TZID=Europe/Paris:${to}`, `RRULE:FREQ=${freq}`),
    ));
    await call('update_event', { uid: 'point', end });
    expect(spans()).toEqual([[`DTSTART;TZID=Europe/Paris:${from}`, `DTEND;TZID=Europe/Paris:${moved}`]]);
  });

  // Their DTEND is the day after the last: Tuesdays and Thursdays, two days from Monday and from Wednesday, Monday to
  // Friday, then days that overlap
  it.each([
    ['FREQ=WEEKLY;BYDAY=TU,TH', ['20261201', '20261202'], '2027-01-07', '20261203'],
    ['FREQ=WEEKLY;BYDAY=MO,WE', ['20261130', '20261202'], '2027-01-07', '20261201'],
    ['FREQ=WEEKLY', ['20261130', '20261205'], '2027-01-05', '20261201'],
    ['FREQ=DAILY;UNTIL=20261205', ['20261201', '20261204'], '2026-12-03', '20261203'],
  ])('gives a new end to the whole days it is closest to: %s from %o, to %s', async (rule, [from, to], end, moved) => {
    const { call } = await held.open(calendar(vevent('SUMMARY:Point', `DTSTART;VALUE=DATE:${from}`, `DTEND;VALUE=DATE:${to}`, `RRULE:${rule}`)));
    await call('update_event', { uid: 'point', end });
    expect(spans()).toEqual([[`DTSTART;VALUE=DATE:${from}`, `DTEND;VALUE=DATE:${moved}`]]);
  });

  it.each([
    [{ start: '2026-12-29T14:00:00+01:00', end: '2026-12-29T13:00:00+01:00' }, '2026-12-29 14:00', '2026-12-29 13:00'],
    [{ end: '2026-12-29T10:00:00+01:00' }, '2026-12-29 10:00', '2026-12-29 10:00'],
  ])('does not end a series before it starts: %o', async (times, start, end) => {
    const { call } = await held.open(calendar(PARIS, vevent(...TUESDAYS)));
    const before = held.stored;
    expect(await call('update_event', { uid: 'point', ...times })).toEqual({ isError: true, text: `End date must be after start date. Start: ${start}, End: ${end}` });
    expect([held.stored, held.prompts]).toEqual([before, []]);
  });

  // Versions up to 5.2.0 started the series there, without its first occurrences
  it.each([{ start: '2027-01-05T10:00:00+01:00' }, { end: '2027-01-05T11:00:00+01:00' }])('does not move a series to the times it has: %o', async (times) => {
    const { call } = await held.open(calendar(PARIS, vevent(...TUESDAYS)));
    const before = held.stored;
    expect(await call('update_event', { uid: 'point', ...times })).toEqual({
      isError: true,
      text: 'The occurrences of "Point" already have these times: nothing was changed. To start it later, delete its first occurrences, each with delete_event and its instanceDate.',
    });
    expect([held.stored, held.prompts]).toEqual([before, []]);
  });

  // The tools show a series by its first occurrence, and the last of whole days, not the day after
  it.each<[string, string[], Record<string, string>, string, string]>([
    ['its day', [...TUESDAYS.slice(0, 3), 'RRULE:FREQ=WEEKLY;BYDAY=TU'], { title: 'Moved', start: '2026-12-30T14:00:00+01:00', location: 'Room 2' },
      '\ntitle → Moved\nstart → 2026-12-02 14:00\nend → 2026-12-02 15:00\nlocation → Room 2\nRepeats: RRULE:FREQ=WEEKLY;BYDAY=WE',
      'title: "Moved", start: 2026-12-02 14:00, end: 2026-12-02 15:00, recurrence: FREQ=WEEKLY;BYDAY=WE, location: "Room 2"'],
    // Outlook writes what goes without saying
    ['its end', [...TUESDAYS.slice(0, 3), 'RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TU;WKST=MO'], { start: '2026-12-29T10:00:00+01:00', end: '2026-12-29T11:30:00+01:00' },
      'end → 2026-12-01 11:30\nRepeats: RRULE:FREQ=WEEKLY;BYDAY=TU', 'end: 2026-12-01 11:30'],
    ['whole days', ['SUMMARY:Point', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261203', 'RRULE:FREQ=WEEKLY'], { start: '2026-12-31' },
      '\nstart → 2026-12-03\nend → 2026-12-04\nRepeats: RRULE:FREQ=WEEKLY', 'start: 2026-12-03, end: 2026-12-04'],
    // "in two hours", said at 8:00 and 20 seconds
    ['its seconds', ['SUMMARY:Point', 'DTSTART;TZID=Europe/Paris:20261201T100020', 'DTEND;TZID=Europe/Paris:20261201T110020', 'RRULE:FREQ=WEEKLY'], { start: '2026-12-29T10:00:00+01:00' },
      '\nstart → 2026-12-01 10:00\nend → 2026-12-01 11:00\nRepeats: RRULE:FREQ=WEEKLY', 'start: 2026-12-01 10:00, end: 2026-12-01 11:00'],
  ])('tells what changes in a whole series: %s', async (_case, lines, changes, asked, answered) => {
    const { call } = await held.open(calendar(PARIS, vevent(...lines, 'ATTENDEE;CN=Bob:mailto:bob@example.com')));
    const { text } = await call('update_event', { uid: 'point', ...changes });
    expect(held.prompts).toEqual([expect.stringContaining(`\nChanges: ${asked}\nNotified: Bob (`)]);
    expect(text).toContain(`Event updated successfully: Point\nChanges: ${answered}\n\nThe whole series was updated: these are the times of its first occurrence.\n`);
  });

  it('leaves the times of a series alone when they do not change', async () => {
    const { call } = await held.open(calendar(vevent('SUMMARY:Point', 'DTSTART:20261201T090000Z', 'DTEND:20261201T100000Z', 'RRULE:FREQ=WEEKLY', 'EXDATE:20270323T090000Z')));
    expect(await call('update_event', { uid: 'point', title: 'Changed' })).toEqual({ isError: false, text: 'Event updated successfully: Point\nChanges: title: "Changed"' });
    expect(held.vevents()[0]).toEqual(expect.arrayContaining(['SUMMARY:Changed', 'DTSTART:20261201T090000Z', 'DTEND:20261201T100000Z', 'EXDATE:20270323T090000Z']));

    const { call: again } = await held.open(calendar(PARIS, vevent(...TUESDAYS)));
    expect((await again('update_event', { uid: 'point', title: 'Changed', start: '2026-12-29T10:00:00+01:00' })).text).toBe('Event updated successfully: Point\nChanges: title: "Changed"');
  });

  // Versions up to 5.2.0 created every series in UTC: listed at 10:00 in the winter, this one is at 11:00 from March on
  it.each(['2026-12-29T10:00:00+01:00', '2027-03-30T10:00:00+02:00'])('gives a series in UTC the time zone of the user: %s', async (start) => {
    const { call, agenda } = await held.open(calendar(vevent('SUMMARY:Point', 'DTSTART:20261201T090000Z', 'DTEND:20261201T100000Z', 'RRULE:FREQ=WEEKLY', 'EXDATE:20270323T090000Z')));
    await call('update_event', { uid: 'point', start });
    expect(await agenda('2027-03-15 to 2027-04-07')).toEqual(['Mar 16', 'Mar 30', 'Apr 6'].map((day) => `Point: Tue, ${day}, 10:00 AM - 11:00 AM (Europe/Paris)`));
    expect(held.vevents()[0]).toEqual(expect.arrayContaining([
      'DTSTART;TZID=Europe/Paris:20261201T100000', 'DTEND;TZID=Europe/Paris:20261201T110000', 'EXDATE;TZID=Europe/Paris:20270323T100000',
    ]));
    expect(held.stored).toContain('BEGIN:VTIMEZONE\r\nTZID:Europe/Paris\r\n');
  });

  // In the winter, London is on UTC
  it('gives a series in UTC the time zone of the user even if its times stay the same', async () => {
    const { call } = await held.open(calendar(vevent('SUMMARY:Point', 'DTSTART:20261201T100000Z', 'DTEND:20261201T110000Z', 'RRULE:FREQ=WEEKLY')), 'Europe/London');
    expect(await call('update_event', { uid: 'point', start: '2026-12-29T10:00:00Z' })).toEqual({
      isError: false,
      text: 'Event updated successfully: Point\nChanges: time zone: Europe/London\n\nThe whole series was updated.',
    });
    expect(held.prompts).toEqual([expect.stringContaining('\nChanges: time zone → Europe/London\nRepeats: RRULE:FREQ=WEEKLY')]);
    expect(spans()).toEqual([['DTSTART;TZID=Europe/London:20261201T100000', 'DTEND;TZID=Europe/London:20261201T110000']]);
  });

  // Monday, then every Tuesday: Twake Calendar shows that Monday as well
  it.each([
    ['2026-11-30T11:00:00+01:00', '20261130T110000', 'TU'],
    ['2026-12-29T11:00:00+01:00', '20261130T110000', 'TU'],
    ['2026-12-30T11:00:00+01:00', '20261201T110000', 'WE'],
  ])('moves the start of a series that its rule does not give: %s', async (start, first, day) => {
    const { call } = await held.open(calendar(PARIS, vevent('SUMMARY:Point', 'DTSTART;TZID=Europe/Paris:20261130T100000', 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY;BYDAY=TU')));
    await call('update_event', { uid: 'point', start });
    expect(held.vevents()[0]).toEqual(expect.arrayContaining([`DTSTART;TZID=Europe/Paris:${first}`, `RRULE:FREQ=WEEKLY;BYDAY=${day}`]));
  });

  // Asked for Mondays at 8:00 in Tokyo, they wrote this: Sunday at 23:00 in UTC, then every Monday, which is Tuesday there
  it('gives a series in UTC the day that was meant', async () => {
    const { call, agenda } = await held.open(calendar(vevent('SUMMARY:Point', 'DTSTART:20270103T230000Z', 'DTEND:20270104T000000Z', 'RRULE:FREQ=WEEKLY;BYDAY=MO')), 'Asia/Tokyo');
    await call('update_event', { uid: 'point', start: '2027-01-18T08:00:00+09:00' });
    expect(await agenda('2026-12-28 to 2027-01-20')).toEqual(['Jan 4', 'Jan 11', 'Jan 18'].map((day) => `Point: Mon, ${day}, 8:00 AM - 9:00 AM (Asia/Tokyo)`));
    expect(held.vevents()[0]).toEqual(expect.arrayContaining(['DTSTART;TZID=Asia/Tokyo:20270104T080000', 'DTEND;TZID=Asia/Tokyo:20270104T090000', 'RRULE:FREQ=WEEKLY;BYDAY=MO']));
  });

  // Twake Calendar adds the time zone to a series that this server wrote in UTC when an occurrence is changed there
  it('gives a series in UTC the time zone that its file defines already', async () => {
    const { call } = await held.open(calendar(
      PARIS, vevent('SUMMARY:Point', 'DTSTART:20261201T090000Z', 'DTEND:20261201T100000Z', 'RRULE:FREQ=WEEKLY'),
      vevent('SUMMARY:Moved', 'RECURRENCE-ID:20261222T090000Z', 'DTSTART;TZID=Europe/Paris:20261223T160000', 'DTEND;TZID=Europe/Paris:20261223T170000'),
    ));
    await call('update_event', { uid: 'point', start: '2026-12-29T11:00:00+01:00' });
    expect(held.vevents()).toEqual([
      expect.arrayContaining(['DTSTART;TZID=Europe/Paris:20261201T110000', 'DTEND;TZID=Europe/Paris:20261201T120000']),
      expect.arrayContaining(['RECURRENCE-ID;TZID=Europe/Paris:20261222T110000', 'DTSTART;TZID=Europe/Paris:20261223T160000']),
    ]);
    expect(held.stored.match(/^TZID:.*$/gm)).toEqual(['TZID:Europe/Paris']);
  });

  // A rule may name the day or the time that changes
  it.each([
    ['FREQ=WEEKLY', '2026-12-30T10:00:00+01:00', '20261202T100000', 'FREQ=WEEKLY'],
    ['FREQ=WEEKLY;BYDAY=TU', '2026-12-30T10:00:00+01:00', '20261202T100000', 'FREQ=WEEKLY;BYDAY=WE'],
    ['FREQ=WEEKLY;BYDAY=TU', '2027-01-01T10:00:00+01:00', '20261204T100000', 'FREQ=WEEKLY;BYDAY=FR'],
    ['FREQ=WEEKLY;BYDAY=TU', '2027-01-04T10:00:00+01:00', '20261130T100000', 'FREQ=WEEKLY;BYDAY=MO'],
    ['FREQ=WEEKLY;BYDAY=TU,TH', '2026-12-31T11:00:00+01:00', '20261201T110000', 'FREQ=WEEKLY;BYDAY=TU,TH'],
    ['FREQ=MONTHLY;BYDAY=1TU', '2027-01-05T11:00:00+01:00', '20261201T110000', 'FREQ=MONTHLY;BYDAY=1TU'],
    ['FREQ=MONTHLY;BYDAY=TU;BYSETPOS=1', '2027-01-05T11:00:00+01:00', '20261201T110000', 'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=1'],
    ['FREQ=MONTHLY;BYMONTHDAY=1', '2027-01-04T10:00:00+01:00', '20261204T100000', 'FREQ=MONTHLY;BYMONTHDAY=4'],
    ['FREQ=YEARLY;BYMONTHDAY=1;BYMONTH=12', '2027-11-30T10:00:00+01:00', '20261130T100000', 'FREQ=YEARLY;BYMONTHDAY=30;BYMONTH=11'],
    ['FREQ=DAILY;BYHOUR=10;BYMINUTE=0;BYSECOND=0', '2026-12-29T11:30:15+01:00', '20261201T113015', 'FREQ=DAILY;BYHOUR=11;BYMINUTE=30;BYSECOND=15'],
  ])('moves the rule of a series with it: %s to %s', async (rule, start, first, moved) => {
    const { call } = await held.open(calendar(PARIS, vevent(...TUESDAYS.slice(0, 3), `RRULE:${rule}`)));
    expect(await call('update_event', { uid: 'point', start })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toEqual(expect.arrayContaining([`DTSTART;TZID=Europe/Paris:${first}`, `RRULE:${moved}`]));
  });

  it.each([
    ['FREQ=WEEKLY;BYDAY=TU,TH', '2026-12-30T10:00:00+01:00'],
    ['FREQ=MONTHLY;BYDAY=1TU', '2027-01-06T10:00:00+01:00'],
    ['FREQ=MONTHLY;BYDAY=1TU', '2027-01-12T10:00:00+01:00'],
    // the first Tuesday, in its other form: in September 2027, the first Wednesday is six days before
    ['FREQ=MONTHLY;BYDAY=TU;BYSETPOS=1', '2027-01-06T10:00:00+01:00'],
    ['FREQ=MONTHLY;BYMONTHDAY=-1', '2027-01-30T10:00:00+01:00'],
    ['FREQ=DAILY;BYHOUR=10,15', '2026-12-29T11:00:00+01:00'],
  ])('does not move a series whose rule names more than what changes: %s to %s', async (rule, start) => {
    const { call } = await held.open(calendar(PARIS, vevent(...TUESDAYS.slice(0, 3), `RRULE:${rule}`)));
    const before = held.stored;
    expect(await call('update_event', { uid: 'point', start })).toEqual({
      isError: true,
      text: `The rule of "Point" (${rule}) does not let all its occurrences move as this one. Ask the user to do it in the Twake Calendar web app.`,
    });
    expect([held.stored, held.prompts]).toEqual([before, []]);
  });

  // The months have no fixed length: from the 2nd to the 28th is 26 days later in each, and 5 days earlier in some only
  it.each([
    ['20261202', 'FREQ=MONTHLY', '20270302', '2027-01-28', '20261228', '20270328'],
    ['20261202', 'FREQ=MONTHLY;BYMONTHDAY=2', '20270302', '2027-01-28', '20261228', '20270328'],
    ['20261228', 'FREQ=MONTHLY', '20270328', '2027-01-30', '20261230', '20270330'],
    ['20270315', 'FREQ=YEARLY', '20270315', '2027-02-15', '20270215', '20270215'],
  ])('moves a series within the month: from %s, %s without %s, to %s', async (first, rule, deleted, day, moved, stillDeleted) => {
    const { call } = await held.open(calendar(PARIS, vevent(
      'SUMMARY:Point', `DTSTART;TZID=Europe/Paris:${first}T100000`, 'DURATION:PT1H', `RRULE:${rule}`, `EXDATE;TZID=Europe/Paris:${deleted}T100000`,
    )));
    expect(await call('update_event', { uid: 'point', start: `${day}T10:00:00+01:00` })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toEqual(expect.arrayContaining([`DTSTART;TZID=Europe/Paris:${moved}T100000`, `EXDATE;TZID=Europe/Paris:${stillDeleted}T100000`]));
  });

  it.each([
    ['dates added to it', ['RDATE;TZID=Europe/Paris:20261230T100000']],
    ['a second rule', ['RRULE:FREQ=MONTHLY']],
    ['a change from an occurrence on', ['END:VEVENT', 'BEGIN:VEVENT', 'UID:point', 'RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=Europe/Paris:20261229T100000', 'DTSTART;TZID=Europe/Paris:20261229T140000']],
  ])('does not move a series that is more than a rule: %s', async (_case, lines) => {
    const { call } = await held.open(calendar(PARIS, vevent(...TUESDAYS, ...lines)));
    const before = held.stored;
    expect(await call('update_event', { uid: 'point', start: '2026-12-29T11:00:00+01:00' })).toEqual({
      isError: true,
      text: '"Point" is more than a rule: it has a second one, dates added to it, or a change that applies to an occurrence and all the later ones. This tool cannot move it. Ask the user to do it in the Twake Calendar web app.',
    });
    expect([held.stored, held.prompts]).toEqual([before, []]);
  });

  // February has one more day in 2028, and no 30th: the first occurrence, the one named, the last, or one deleted or changed alone would be another one
  it.each([
    ['20270215', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=15', '2028-03-15'],
    ['20270215', 'FREQ=YEARLY', '2028-03-15'],
    ['20260215', 'FREQ=YEARLY;UNTIL=20280215T090000Z', '2026-03-15'],
    ['20261228', 'FREQ=MONTHLY', '2026-12-30', 'EXDATE;TZID=Europe/Paris:20270228T100000'],
    ['20261228', 'FREQ=MONTHLY', '2026-12-30', 'END:VEVENT', 'BEGIN:VEVENT', 'UID:point', 'RECURRENCE-ID;TZID=Europe/Paris:20270228T100000', 'DTSTART;TZID=Europe/Paris:20270228T100000'],
  ])('does not move a series when one of its dates cannot follow: from %s, %s to %s', async (first, rule, day, ...lines) => {
    const { call } = await held.open(calendar(PARIS, vevent('SUMMARY:Point', `DTSTART;TZID=Europe/Paris:${first}T100000`, 'DURATION:PT1H', `RRULE:${rule}`, ...lines)));
    const before = held.stored;
    expect(await call('update_event', { uid: 'point', start: `${day}T10:00:00+01:00` })).toEqual({
      isError: true,
      text: `The rule of "Point" (${rule}) does not let all its occurrences move as this one. Ask the user to do it in the Twake Calendar web app.`,
    });
    expect([held.stored, held.prompts]).toEqual([before, []]);
  });

  // The day stands for its midnight, before the only occurrence: Twake Calendar shows that one all the same
  it.each(['FREQ=WEEKLY', 'FREQ=WEEKLY;BYDAY=WE'])('moves a series that ends on the day it starts: %s', async (rule) => {
    const { call } = await held.open(calendar(PARIS, vevent(...TUESDAYS.slice(0, 3), `RRULE:${rule};UNTIL=20261201`)));
    expect(await call('update_event', { uid: 'point', start: '2026-12-01T14:00:00+01:00' })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toEqual(expect.arrayContaining(['DTSTART;TZID=Europe/Paris:20261201T140000', `RRULE:${rule};UNTIL=20261201T130000Z`]));
  });

  // The last occurrence, which an UNTIL may name exactly or leave far behind
  it.each([
    ['UNTIL=20270330T080000Z', 'UNTIL=20270331T120000Z'],
    ['UNTIL=20270402T215959Z', 'UNTIL=20270331T120000Z'],
    ['COUNT=18', 'COUNT=18'],
  ])('ends a series with the same occurrence as before: %s', async (end, moved) => {
    const { call, agenda } = await held.open(calendar(PARIS, vevent(...TUESDAYS.slice(0, 3), `RRULE:FREQ=WEEKLY;${end}`)));
    await call('update_event', { uid: 'point', start: '2026-12-30T14:00:00+01:00' });
    expect(await agenda('2027-03-20 to 2027-05-01')).toEqual(['Mar 24', 'Mar 31'].map((day) => `Point: Wed, ${day}, 2:00 PM - 3:00 PM (Europe/Paris)`));
    expect(held.vevents()[0]).toContain(`RRULE:FREQ=WEEKLY;${moved}`);
  });

  // Without a time zone, or in one that the file does not define, a series is on the clock of this process
  const onItsClock = (hour: number) => new Date(2026, 11, 22, hour).toISOString().replace(/[-:]|\.000/g, '');
  it.each([
    ['DTSTART', '20261222T100000', '20261222T110000'],
    ['DTSTART;TZID=Unknown', onItsClock(10), onItsClock(11)],
  ])('ends a series whose time zone is not known: %s', async (dtstart, until, moved) => {
    const { call } = await held.open(calendar(vevent('SUMMARY:Point', `${dtstart}:20261201T100000`, 'DURATION:PT1H', `RRULE:FREQ=WEEKLY;UNTIL=${until}`)), '');
    await call('update_event', { uid: 'point', start: new Date(2026, 11, 8, 11).toISOString() });
    expect(held.vevents()[0]).toEqual(expect.arrayContaining([`${dtstart}:20261201T110000`, `RRULE:FREQ=WEEKLY;UNTIL=${moved}`]));
  });

  // Some calendars write a series without an end so: its last occurrence is millions of days away, too far to count them
  it('moves a series that ends centuries later', async () => {
    const { call } = await held.open(calendar(PARIS, vevent(...TUESDAYS.slice(0, 3), 'RRULE:FREQ=DAILY;UNTIL=99991231T225959Z')));
    expect(await call('update_event', { uid: 'point', start: '2026-12-29T14:00:00+01:00' })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toEqual(expect.arrayContaining(['DTSTART;TZID=Europe/Paris:20261201T140000', 'RRULE:FREQ=DAILY;UNTIL=99991231T225959Z']));
  });

  // Some calendars give a time in UTC for a day
  it.each([['20270112', 'EXDATE;VALUE=DATE:20261222'], ['20270112T000000Z', 'EXDATE:20261222T000000Z']])('moves a series on whole days until %s, %s', async (until, exdate) => {
    const { call } = await held.open(calendar(
      vevent('SUMMARY:Point', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261203', `RRULE:FREQ=WEEKLY;UNTIL=${until}`, exdate),
      vevent('SUMMARY:Renamed', 'RECURRENCE-ID;VALUE=DATE:20261215', 'DTSTART;VALUE=DATE:20261215', 'DTEND;VALUE=DATE:20261217'),
    ));
    expect(await call('update_event', { uid: 'point', start: '2026-12-31' })).toMatchObject({ isError: false });
    expect(held.vevents()).toEqual([
      expect.arrayContaining(['DTSTART;VALUE=DATE:20261203', 'DTEND;VALUE=DATE:20261205', 'RRULE:FREQ=WEEKLY;UNTIL=20270114', 'EXDATE;VALUE=DATE:20261224']),
      expect.arrayContaining(['RECURRENCE-ID;VALUE=DATE:20261217', 'DTSTART;VALUE=DATE:20261217', 'DTEND;VALUE=DATE:20261219']),
    ]);
  });

  // All of them name the occurrence of Tuesday 23 March at 10:00 in Paris
  it.each([
    ['Europe/Paris', 'EXDATE:20270323T090000Z', 'EXDATE;TZID=Europe/Paris:20270323T110000'],
    ['Europe/Paris', 'EXDATE;TZID=America/New_York:20270323T050000', 'EXDATE;TZID=Europe/Paris:20270323T110000'],
    ['Europe/Paris', 'EXDATE:20270323T100000', 'EXDATE;TZID=Europe/Paris:20270323T110000'],
    ['Europe/Paris', 'EXDATE;VALUE=DATE:20270323', 'EXDATE;TZID=Europe/Paris:20270323T110000'],
    ['UTC','EXDATE;TZID=America/New_York:20270323T050000', 'EXDATE:20270323T100000Z'],
  ])('writes a deleted occurrence as the series, in %s: %s', async (timeZone, deleted, moved) => {
    const times = timeZone === 'UTC' ? ['SUMMARY:Point', 'DTSTART:20261201T090000Z', 'DTEND:20261201T100000Z', 'RRULE:FREQ=WEEKLY'] : TUESDAYS;
    const { call } = await held.open(calendar(PARIS, NEW_YORK, vevent(...times, deleted)), timeZone);
    await call('update_event', { uid: 'point', start: '2026-12-29T11:00:00+01:00' });
    expect(held.vevents()[0]).toContain(moved);
  });

  // Versions up to 5.2.0 deleted the occurrence of a day so, at noon: it is still there
  it('leaves an occurrence that no deletion names, even at noon', async () => {
    const { call, agenda } = await held.open(calendar(PARIS, vevent(...TUESDAYS, 'EXDATE:20261229T110000Z')));
    await call('update_event', { uid: 'point', start: '2026-12-29T12:00:00+01:00' });
    expect(await agenda('2026-12-28 to 2026-12-30')).toEqual(['Point: Tue, Dec 29, 12:00 PM - 1:00 PM (Europe/Paris)']);
  });

  // An event ends at a DTEND or after a DURATION, never both (RFC 5545)
  it.each([
    [{ start: '2026-12-29T14:00:00+01:00' }, [
      ['DURATION:PT1H', 'DTSTART;TZID=Europe/Paris:20261201T140000'], ['DURATION:PT1H', 'DTSTART;TZID=Europe/Paris:20261208T140000'],
    ]],
    [{ end: '2026-12-29T11:30:00+01:00' }, [
      ['DTSTART;TZID=Europe/Paris:20261201T100000', 'DTEND;TZID=Europe/Paris:20261201T113000'],
      ['DTSTART;TZID=Europe/Paris:20261208T100000', 'DTEND;TZID=Europe/Paris:20261208T113000'],
    ]],
  ])('moves a series that has a duration: %o', async (times, expected) => {
    const { call } = await held.open(calendar(
      PARIS, vevent('SUMMARY:Point', 'DURATION:PT1H', 'DTSTART;TZID=Europe/Paris:20261201T100000', 'RRULE:FREQ=WEEKLY'),
      vevent('SUMMARY:Renamed', 'DURATION:PT1H', 'RECURRENCE-ID;TZID=Europe/Paris:20261208T100000', 'DTSTART;TZID=Europe/Paris:20261208T100000'),
    ));
    expect(await call('update_event', { uid: 'point', ...times })).toMatchObject({ isError: false });
    expect(spans()).toEqual(expected);
  });

  it('moves a series that ends in another time zone', async () => {
    const { call } = await held.open(calendar(
      PARIS, NEW_YORK, vevent('SUMMARY:Flight', 'DTSTART;TZID=Europe/Paris:20261201T100000', 'DTEND;TZID=America/New_York:20261201T120000', 'RRULE:FREQ=WEEKLY'),
    ));
    await call('update_event', { uid: 'point', start: '2026-12-29T11:00:00+01:00' });
    expect(spans()).toEqual([['DTSTART;TZID=Europe/Paris:20261201T110000', 'DTEND;TZID=Europe/Paris:20261201T190000']]);
  });

  /** The occurrence of a day, changed alone: its times are given on the clock of Paris */
  const changed = (day: string, start: string, end: string, ...lines: string[]) =>
    vevent(`RECURRENCE-ID;TZID=Europe/Paris:${day}T100000`, `DTSTART;TZID=Europe/Paris:${start}`, `DTEND;TZID=Europe/Paris:${end}`, ...lines);

  it.each(['2026-12-29', '2026-12-08'])('moves the occurrences that were changed alone, unless they were given another time: by the one of %s', async (day) => {
    const { call, agenda } = await held.open(calendar(
      PARIS, vevent(...TUESDAYS),
      changed('20261208', '20261208T100000', '20261208T110000', 'SUMMARY:Renamed', 'SEQUENCE:2'),
      changed('20261215', '20261215T100000', '20261215T120000', 'SUMMARY:Longer'),
      changed('20261222', '20261223T160000', '20261223T173000', 'SUMMARY:Moved'),
      changed('20270105', '20270105T100000', '20270105T110000', 'SUMMARY:Cancelled', 'STATUS:CANCELLED'),
    ));
    await call('update_event', { uid: 'point', start: `${day}T14:00:00+01:00`, end: `${day}T14:45:00+01:00` });
    expect(await agenda('2026-11-20 to 2027-01-13')).toEqual([
      'Point: Tue, Dec 1, 2:00 PM - 2:45 PM (Europe/Paris)',
      'Renamed: Tue, Dec 8, 2:00 PM - 2:45 PM (Europe/Paris)',
      'Longer: Tue, Dec 15, 2:00 PM - 4:00 PM (Europe/Paris)',
      'Moved: Wed, Dec 23, 4:00 PM - 5:30 PM (Europe/Paris)',
      'Point: Tue, Dec 29, 2:00 PM - 2:45 PM (Europe/Paris)',
      'Point: Tue, Jan 12, 2:00 PM - 2:45 PM (Europe/Paris)',
    ]);
    // each one is a new version for its guests
    expect(held.vevents().map((lines) => lines.filter((line) => /^(DTSTAMP|SEQUENCE)/.test(line)).sort())).toEqual(
      [1, 3, 1, 1, 1].map((sequence) => ['DTSTAMP:20261226T090000Z', `SEQUENCE:${sequence}`]),
    );
  });

  // In UTC without the "Z": on Tuesday the 8th at 10:00 in Paris, and on Wednesday the 16th at 14:00
  it('moves the occurrences that versions 3.0 to 5.2.0 changed alone', async () => {
    const { call } = await held.open(calendar(
      PARIS, vevent(...TUESDAYS),
      vevent('RECURRENCE-ID:20261208T090000', 'DTSTART:20261208T090000', 'DTEND:20261208T100000', 'SUMMARY:Renamed'),
      vevent('RECURRENCE-ID:20261215T090000', 'DTSTART:20261216T130000', 'DTEND:20261216T140000', 'SUMMARY:Moved'),
    ));
    await call('update_event', { uid: 'point', start: '2026-12-29T11:00:00+01:00' });
    expect(held.vevents().slice(1)).toEqual([
      expect.arrayContaining(['RECURRENCE-ID;TZID=Europe/Paris:20261208T110000', 'DTSTART;TZID=Europe/Paris:20261208T110000', 'DTEND;TZID=Europe/Paris:20261208T120000']),
      expect.arrayContaining(['RECURRENCE-ID;TZID=Europe/Paris:20261215T110000', 'DTSTART:20261216T130000Z', 'DTEND:20261216T140000Z']),
    ]);
  });

  // The user sees it that Wednesday: taken for the new day of the one of Tuesday, it would move them all to Wednesdays
  it.each([
    [{ start: '2026-12-23T15:00:00+01:00' }, ['20261223T160000', '20261223T173000'], '2026-12-23 16:00'],
    [{ end: '2026-12-24T01:00:00+01:00' }, ['20261223T230000', '20261224T003000'], '2026-12-23 23:00'],
  ])('does not move a series by an occurrence that was moved alone: %o', async (times, [start, end], occurrence) => {
    const { call } = await held.open(calendar(PARIS, vevent(...TUESDAYS), changed('20261222', start, end, 'SUMMARY:Moved')));
    const before = held.stored;
    expect(await call('update_event', { uid: 'point', ...times })).toEqual({
      isError: true,
      text: `The occurrence of "Point" on ${occurrence} was moved alone. Call again with the new times of another one: the whole series moves as it does.`,
    });
    expect([held.stored, held.prompts]).toEqual([before, []]);
  });

  it('does not move a series on whole days by an occurrence that was moved alone', async () => {
    const { call } = await held.open(calendar(
      vevent('SUMMARY:Point', 'DTSTART;VALUE=DATE:20261201', 'RRULE:FREQ=WEEKLY'),
      vevent('SUMMARY:Moved', 'RECURRENCE-ID;VALUE=DATE:20261222', 'DTSTART;VALUE=DATE:20261223'),
    ));
    expect((await call('update_event', { uid: 'point', start: '2026-12-23' })).text).toContain('The occurrence of "Point" on 2026-12-23 was moved alone.');
  });
});
