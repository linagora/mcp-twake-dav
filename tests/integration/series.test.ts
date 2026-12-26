/**
 * A whole series, created or moved: it stays at its time on the clock of the user when the clocks change, and what
 * was deleted or changed alone moves with it.
 */

import { describe, expect, it } from 'vitest';
import { useAgenda } from '../helpers/agenda.js';

// Saturday 26 December 2026 at 10:00 in Paris
const held = useAgenda(new Date('2026-12-26T09:00:00Z'));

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
