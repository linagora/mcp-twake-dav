/**
 * Dates in English that chrono-node takes for others: the tools act on the day and the time the user said
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { calendar, PARIS, useAgenda, vevent } from '../helpers/agenda.js';

// Saturday 26 December 2026 at 16:00 in Paris
const held = useAgenda(new Date('2026-12-26T15:00:00Z'));

beforeEach(() => void vi.stubEnv('TZ', 'Europe/Paris'));
afterEach(() => void vi.unstubAllEnvs());

describe('create_event', () => {
  it.each([
    ['tomorrow at 14h30', '2026-12-27 14:30'],
    ['tomorrow 14h', '2026-12-27 14:00'],
    ['14h30 tomorrow', '2026-12-27 14:30'],
    ['Dec 29 at 9h', '2026-12-29 09:00'],
    ['Tuesday, December 29, 14H30', '2026-12-29 14:30'],
    ['9h on January 5', '2027-01-05 09:00'],
    ['9h January 5', '2027-01-05 09:00'],
    ['9h the 5th of January', '2027-01-05 09:00'],
    ['9h 2027-01-05', '2027-01-05 09:00'],
    ['14:30 January 5', '2027-01-05 14:30'], // which chrono-node reads as 30 January
    ['14h next Tuesday', '2026-12-29 14:00'],
    ['Tuesday from 14h to 16h30', '2026-12-29 14:00'],
    ['Tuesday 14h-16h', '2026-12-29 14:00'],
    ['Tuesday 21h-midnight', '2026-12-29 21:00'],
    ['between 9h and 10h', '2026-12-26 09:00'],
    ['Tuesday between 14h30 and 16h', '2026-12-29 14:30'],
    ['between 2pm and 4pm on Tuesday', '2026-12-29 14:00'],
    ['between noon and 2pm on Tuesday', '2026-12-29 12:00'],
    ['Tuesday noon to 5am', '2026-12-29 12:00'],
    ['midnight to 5pm on Tuesday', '2026-12-29 00:00'],
    ['Tuesday from midnight to 6am', '2026-12-29 00:00'],
    ['midnight to 6am', '2026-12-27 00:00'],
    ['noon to 2', '2026-12-26 12:00'],
    ['Tuesday between 9:30am and 11am', '2026-12-29 09:30'],
    ['Tuesday between 9am and noon', '2026-12-29 09:00'],
    ['Tuesday between 9h and noon', '2026-12-29 09:00'],
    ['Tuesday from 9:00 to noon', '2026-12-29 09:00'],
    // two times said together are of the same half of the day, unless the second one would come first
    ['Tuesday 2:30 to 4pm', '2026-12-29 14:30'],
    ['Tuesday from 2 to 4pm', '2026-12-29 14:00'],
    ['Tuesday 9:30 to 5pm', '2026-12-29 09:30'],
    ['from 2pm to 4:30 on Tuesday', '2026-12-29 14:00'],
    ['10pm to 2am on Friday', '2027-01-01 22:00'],
    // a dash is not a time zone here
    ['2026-12-29T09:00–10:00', '2026-12-29 09:00'],
    ['Dec 29–11am', '2026-12-29 11:00'],
    ['Dec 29-11am', '2026-12-29 11:00'],
    ['January 5 - 7pm', '2027-01-05 19:00'],
    ['7pm - January 5', '2027-01-05 19:00'],
    // but the one of a time zone is
    ['2027-01-05 10:00 GMT-05:00', '2027-01-05 16:00'],
    ['10am GMT-5 to 12pm GMT-5 on January 5', '2027-01-05 16:00'],
    ['noon January 5', '2027-01-05 12:00'],
    ['January 5 12 noon', '2027-01-05 12:00'], // and not in 2012
    ['January 5, 10 p.m.', '2027-01-05 22:00'], // nor in 2010
    ['January 12 noon', '2027-01-12 12:00'],
    ['2027-01-12 noon', '2027-01-12 12:00'],
    ['14h30 Dec. 29', '2026-12-29 14:30'],
    ['Tuesday at 14h with Alice', '2026-12-29 14:00'],
    ['Tuesday - 14h', '2026-12-29 14:00'],
    ['Tuesday 14h30 CET', '2026-12-29 14:30'],
    ['tomorrow 14h30 for 2h', '2026-12-27 14:30'],
    // two hours, and not two o'clock
    ['in 2h', '2026-12-26 18:00'],
    ['now + 2h', '2026-12-26 18:00'],
    ['now - 2h', '2026-12-26 14:00'],
    ['in about 2h', '2026-12-26 18:00'],
    ['after 2h', '2026-12-26 18:00'],
    ['+2h', '2026-12-26 18:00'],
    ['now -2h', '2026-12-26 14:00'],
    ['2h ago', '2026-12-26 14:00'],
    ['1h 30min ago', '2026-12-26 14:30'],
    ['in 1 day, 2h', '2026-12-27 18:00'],
    ['in a day, 2h', '2026-12-27 18:00'],
    // "mar" is not March here, nor "mon" Monday
    ['2h marketing meeting tomorrow at 3pm', '2026-12-27 15:00'],
    ['2h monitoring session tomorrow at 3pm', '2026-12-27 15:00'],
    ['2h, tomorrow at 3pm', '2026-12-27 15:00'],
    ['2h, tomorrow at noon', '2026-12-27 12:00'],
    ['1h30 on Tuesday 15:00', '2026-12-29 15:00'],
    ['tomorrow at 3pm for 2h', '2026-12-27 15:00'],
    // the next one, although yesterday is nearer
    ['Friday at 10am', '2027-01-01 10:00'],
    ['9am on Friday to 5pm', '2027-01-01 09:00'],
    ['9:30am on Friday to 5pm', '2027-01-01 09:30'],
    ['last Friday at 10am', '2026-12-25 10:00'],
    // it is Saturday, 16:00
    ['Saturday at 6pm', '2026-12-26 18:00'],
    ['Saturday at 9am', '2027-01-02 09:00'],
    ['3pm', '2026-12-26 15:00'],
  ])('starts on %s', async (start, expected) => {
    const { call } = await held.open('');
    expect(await call('create_event', { title: 'Point', start, end: '2027-06-01T10:00' })).toMatchObject({ isError: false });
    expect(held.prompts[0]).toContain(`When: ${expected} → `);
  });

  // a month, lengths, an hour that chrono-node does not have, and two hours that may be of the morning or of the afternoon
  it.each(['previous month', 'every 2h', 'lasting 2h', 'plus 2h', 'at least 2h', 'tomorrow at 24h', 'between 2 and 4', 'Christmas at 14h'])('does not start on %s, which is not a moment', async (start) => {
    const { call } = await held.open('');
    expect(await call('create_event', { title: 'Point', start, end: '2027-06-01T10:00' })).toEqual({ isError: true, text: expect.stringContaining(`"${start}"`) });
  });

  it.each([
    ['Friday at 9am', 'Monday at 6pm', false, '2027-01-01 09:00 → 2027-01-04 18:00'],
    ['Saturday afternoon', 'Saturday at 3:30pm', false, '2026-12-26 15:00 → 15:30'],
    // which ends on the day after the last one
    ['Friday', 'Monday', true, '2027-01-01 → 2027-01-03'],
  ])('goes from %s to %s (whole days: %s)', async (start, end, allDay, expected) => {
    const { call } = await held.open('');
    expect(await call('create_event', { title: 'Point', start, end, allDay })).toMatchObject({ isError: false });
    expect(held.prompts[0]).toContain(`When: ${expected}`);
  });
});

describe('update_event', () => {
  // Tuesday 12 January 2027
  const TIMES = ['DTSTART:20270112T090000Z', 'DTEND:20270112T100000Z'];

  it.each([
    ['its start and its end', TIMES, { start: 'Friday at 9am', end: 'Monday at 6pm' }, ['DTSTART:20270101T080000Z', 'DTEND:20270104T170000Z']],
    ['its end alone', TIMES, { end: 'Tuesday at 6pm' }, ['DTSTART:20270112T090000Z', 'DTEND:20270112T170000Z']],
    ['its end alone, once it is over', ['DTSTART:20261222T090000Z', 'DTEND:20261222T100000Z'], { end: 'Tuesday at 6pm' }, ['DTEND:20261222T170000Z']],
    ['its end alone, once it has begun', ['DTSTART:20261221T090000Z', 'DTEND:20261230T100000Z'], { end: 'Friday at 6pm' }, ['DTEND:20270101T170000Z']],
    // on one Tuesday out of two, and not on the next one
    ['the end of a series', ['DTSTART:20260106T090000Z', 'DTEND:20260106T100000Z', 'RRULE:FREQ=WEEKLY;INTERVAL=2'], { end: 'Tuesday at 6pm' }, ['DTEND;TZID=Europe/Paris:20260106T180000']],
    ['the end of an occurrence', [...TIMES, 'RRULE:FREQ=WEEKLY'], { instanceDate: '2027-01-19', end: 'Tuesday at 6pm' }, ['RECURRENCE-ID:20270119T090000Z', 'DTEND:20270119T170000Z']],
  ])('changes %s', async (_case, lines, changes, expected) => {
    const { call } = await held.open(calendar(vevent(...lines, 'SUMMARY:Point')));
    expect(await call('update_event', { uid: 'point', ...changes })).toMatchObject({ isError: false });
    expect(held.vevents().at(-1)).toEqual(expect.arrayContaining(expected));
  });

  it('counts the days of an event from the day it is for the user', async () => {
    // Sunday 27 December, 04:00
    const { call } = await held.open(calendar(vevent('DTSTART;VALUE=DATE:20261225', 'DTEND;VALUE=DATE:20261229', 'SUMMARY:Point')), 'Pacific/Auckland');
    expect(await call('update_event', { uid: 'point', end: 'Saturday' })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toContain('DTEND;VALUE=DATE:20270102');
  });
});

// A meeting held every day
const DAILY = calendar(PARIS, vevent('DTSTART;TZID=Europe/Paris:20260101T100000', 'DTEND;TZID=Europe/Paris:20260101T110000', 'RRULE:FREQ=DAILY', 'SUMMARY:Point'));

describe.each<[string, (start: string, end: string) => Record<string, unknown>]>([
  ['check_availability', (start, end) => ({ start, end })],
  ['list_invitations', (start, end) => ({ timeRange: { start, end } })],
])('%s', (name, period) => {
  const utc = (time: string) => new Date(time).toISOString().replace(/[-:]|\.\d{3}/g, '');

  it.each([
    ['Friday at 9h30', 'Friday at 18h', '2027-01-01T09:30', '2027-01-01T18:00'],
    ['Monday at 9am', 'Friday at 6pm', '2026-12-28T09:00', '2027-01-01T18:00'],
    ['last Monday at 9am', 'last Friday at 6pm', '2026-12-21T09:00', '2026-12-25T18:00'],
    ['now', 'now + 2h', '2026-12-26T16:00', '2026-12-26T18:00'],
    // the first one after the start
    ['Friday at 9am', 'Monday at 6pm', '2027-01-01T09:00', '2027-01-04T18:00'],
    ['Saturday at 9am', 'Saturday at 6pm', '2027-01-02T09:00', '2027-01-02T18:00'],
    ['Saturday afternoon', 'Saturday at 3:30pm', '2026-12-26T15:00', '2026-12-26T15:30'],
    ['last Monday at 9am', 'Friday at 6pm', '2026-12-21T09:00', '2026-12-25T18:00'],
    ['lundi dernier à 9h', 'Friday at 6pm', '2026-12-21T09:00', '2026-12-25T18:00'],
    ['Monday at 9am', 'next Friday at 6pm', '2026-12-28T09:00', '2027-01-01T18:00'],
    // or after today, when it started on a date before
    ['December 14 at 9am', 'Friday at 6pm', '2026-12-14T09:00', '2027-01-01T18:00'],
    ['last month', 'Friday at 6pm', '2026-11-26T16:00', '2027-01-01T18:00'],
  ])('looks from %s to %s', async (start, end, from, to) => {
    const { call } = await held.open(DAILY);
    expect(await call(name, period(start, end))).toMatchObject({ isError: false });
    expect(held.search).toContain(`start="${utc(from)}" end="${utc(to)}"`);
  });

  it.each([['Friday at 6pm', 'Friday at 9am'], ['tomorrow at 9am', 'today at 6pm']])('refuses to look from %s to %s', async (start, end) => {
    const { call } = await held.open(DAILY);
    expect(await call(name, period(start, end))).toEqual({ isError: true, text: expect.stringContaining('End date must be after start date') });
  });
});

describe('get_events_in_range', () => {
  it.each([
    ['last Tuesday', ['Tue, Dec 22']],
    ['previous Tuesday', ['Tue, Dec 22']],
    ['last Thursday to last Friday', ['Thu, Dec 24', 'Fri, Dec 25']],
    ['last October', ['Thu, Oct 1']],
    ['Friday', ['Fri, Jan 1']],
    ['Friday to Monday', ['Fri, Jan 1', 'Sat, Jan 2', 'Sun, Jan 3', 'Mon, Jan 4']],
    ['Tuesday 9am to Friday 5pm', ['Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31', 'Fri, Jan 1']],
    ['9am on Tuesday to 5pm on Friday', ['Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31', 'Fri, Jan 1']],
    ['Tue 9h - Fri 17h', ['Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31', 'Fri, Jan 1']],
    ['tomorrow to Friday', ['Sun, Dec 27', 'Mon, Dec 28', 'Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31', 'Fri, Jan 1']],
    ['Monday to Friday next week', ['Mon, Dec 28', 'Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31', 'Fri, Jan 1']],
    ['last Monday to Tuesday', ['Mon, Dec 21', 'Tue, Dec 22']],
    ['December 25 to Monday', ['Fri, Dec 25', 'Sat, Dec 26', 'Sun, Dec 27', 'Mon, Dec 28']],
    ['Friday to next Monday', ['Fri, Jan 1', 'Sat, Jan 2', 'Sun, Jan 3', 'Mon, Jan 4']],
    ['Friday to next Friday', ['Fri, Jan 1', 'Sat, Jan 2', 'Sun, Jan 3', 'Mon, Jan 4', 'Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7', 'Fri, Jan 8']],
    ['Friday to January 2', ['Fri, Jan 1', 'Sat, Jan 2']],
    ['Friday to January 1', ['Fri, Jan 1']],
    ['today to Saturday', ['Sat, Dec 26', 'Sun, Dec 27', 'Mon, Dec 28', 'Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31', 'Fri, Jan 1', 'Sat, Jan 2']],
    ['Friday to tomorrow', ['Fri, Dec 25', 'Sat, Dec 26', 'Sun, Dec 27']],
    ['Thursday to today', ['Thu, Dec 24', 'Fri, Dec 25', 'Sat, Dec 26']],
    ['Wednesday to last Friday', ['Wed, Dec 23', 'Thu, Dec 24', 'Fri, Dec 25']],
    ['January 5 to 2 weeks from now', ['Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7', 'Fri, Jan 8', 'Sat, Jan 9']],
    // the year of one side is the one of both
    ['March 3, 2026 to March 5', ['Tue, Mar 3', 'Wed, Mar 4', 'Thu, Mar 5']],
    ['January 5 to January 7, 2026', ['Mon, Jan 5', 'Tue, Jan 6', 'Wed, Jan 7']],
    ['December 23 to yesterday', ['Wed, Dec 23', 'Thu, Dec 24', 'Fri, Dec 25']],
    ['half past two on Friday', ['Fri, Jan 1']], // which leaves the time out
    ['between January 5 and January 7', ['Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7']],
    ['from the 5th to the 7th of January', ['Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7']],
    ['Tuesday 14h-16h', ['Tue, Dec 29']],
    ['9am on Friday to 5pm', ['Fri, Jan 1']],
    ['Friday until 5pm', ['Fri, Jan 1']],
    ['next Friday until noon', ['Fri, Jan 1']],
    ['Friday to Monday until 5pm', ['Fri, Jan 1', 'Sat, Jan 2', 'Sun, Jan 3', 'Mon, Jan 4']],
    ['Friday 9am to noon', ['Fri, Jan 1']],
    ['Friday 9pm to midnight', ['Fri, Jan 1']],
    ['9am to noon on Friday', ['Fri, Jan 1']],
    ['9am on Friday - midnight', ['Fri, Jan 1']],
    ['noon to midnight on Friday', ['Fri, Jan 1']],
    ['midnight to 6am', ['Sun, Dec 27']],
    ['Dec 29-noon', ['Tue, Dec 29']],
    // the end has a day of its own
    ['Friday 6pm to noon Sunday', ['Fri, Jan 1', 'Sat, Jan 2', 'Sun, Jan 3']],
    ['Friday 9am to 5pm on Sunday', ['Fri, Jan 1', 'Sat, Jan 2', 'Sun, Jan 3']],
    ['Friday 9am through 5pm Sunday', ['Fri, Jan 1', 'Sat, Jan 2', 'Sun, Jan 3']],
    ['Friday 9pm to midnight Saturday', ['Fri, Jan 1', 'Sat, Jan 2']],
    ['Dec 29 9:00-noon on Dec 31', ['Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31']],
    ['January 3 9am to noon on 5 January', ['Sun, Jan 3', 'Mon, Jan 4', 'Tue, Jan 5']],
    ['3 January 9am to 5 January 5pm', ['Sun, Jan 3', 'Mon, Jan 4', 'Tue, Jan 5']],
    ['December 30 to 2 January', ['Wed, Dec 30', 'Thu, Dec 31', 'Fri, Jan 1', 'Sat, Jan 2']],
    ['2026-12-27 09:00 to 2026-12-29 17:00', ['Sun, Dec 27', 'Mon, Dec 28', 'Tue, Dec 29']],
    ['December 27 9am until midnight 2026-12-29', ['Sun, Dec 27', 'Mon, Dec 28', 'Tue, Dec 29']],
    ['9am on December 27 to 28/12/2026 5pm', ['Sun, Dec 27', 'Mon, Dec 28']], // and not in 2012
    ['tomorrow 9am to 5pm on the 28th of December', ['Sun, Dec 27', 'Mon, Dec 28']],
    ['6pm to noon on Sunday', ['Sat, Dec 26', 'Sun, Dec 27']],
    ['9am on December 29–5pm Thursday', ['Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31']],
    ['9am on December 29-17:00 Thursday', ['Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31']],
    ['14:30 January 5 to 9am 7th of January', ['Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7']],
    ['January 5 to noon January 7', ['Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7']],
    ['9am January 5 to 5pm January 7', ['Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7']],
    ['January 12 noon to January 13 noon', ['Tue, Jan 12', 'Wed, Jan 13']],
    ['9am on Sunday-5pm Monday', ['Sun, Dec 27', 'Mon, Dec 28']],
    ['Tuesday 14h to 5pm', ['Tue, Dec 29']],
    ['Tuesday 2pm to 4:30', ['Tue, Dec 29']],
    ['January 5 through 7', ['Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7']],
    ['Jan 5–7', ['Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7']],
    ['Monday to Wednesday 9am to 5pm', ['Mon, Dec 28', 'Tue, Dec 29', 'Wed, Dec 30']],
    ['9am-5pm Monday to Wednesday', ['Mon, Dec 28', 'Tue, Dec 29', 'Wed, Dec 30']],
    ['Friday 9am to 5pm next week', ['Fri, Jan 1']],
    // it is Saturday, 16:00
    ['Saturday', ['Sat, Dec 26']],
    ['Saturday afternoon', ['Sat, Dec 26']],
    ['Saturday morning', ['Sat, Jan 2']],
    ['Saturday 9am to 5pm', ['Sat, Dec 26']],
    ['Saturday 9am to Saturday 5pm', ['Sat, Dec 26']],
    ['Saturday 9am to Monday 5pm', ['Sat, Dec 26', 'Sun, Dec 27', 'Mon, Dec 28']],
    ['9am on Saturday to 5pm on Monday', ['Sat, Dec 26', 'Sun, Dec 27', 'Mon, Dec 28']],
    ['this morning', ['Sat, Dec 26']],
    ['one week from today', ['Sat, Jan 2']],
    // a week, and not a period that would end before its start
    ['Friday to Friday', ['Fri, Jan 1', 'Sat, Jan 2', 'Sun, Jan 3', 'Mon, Jan 4', 'Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7', 'Fri, Jan 8']],
    ['Friday 5pm to Friday 5pm', ['Fri, Jan 1', 'Sat, Jan 2', 'Sun, Jan 3', 'Mon, Jan 4', 'Tue, Jan 5', 'Wed, Jan 6', 'Thu, Jan 7', 'Fri, Jan 8']],
    ['today to Saturday 9am', ['Sat, Dec 26', 'Sun, Dec 27', 'Mon, Dec 28', 'Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31', 'Fri, Jan 1', 'Sat, Jan 2']],
    // 26 December 2027 is a Sunday
    ['December 26', ['Sat, Dec 26']],
    ['December 25 to December 27', ['Fri, Dec 25', 'Sat, Dec 26', 'Sun, Dec 27']],
    ['December 24 to December 25', ['Fri, Dec 24', 'Sat, Dec 25']],
    ['December 20', ['Mon, Dec 20']],
    // 22 December 2026, as the tools write it
    ['Tue, Dec 22', ['Tue, Dec 22']],
  ])('lists the days of %s', async (when, days) => {
    const { agenda } = await held.open(DAILY);
    expect((await agenda(when)).map((event) => /\w{3}, \w{3} \d+/.exec(event)![0])).toEqual(days);
  });

  it.each([
    ['Saturday afternoon', '2026-12-26T19:00', ['Sat, Jan 2']],
    ['Saturday 9am to 5pm', '2026-12-26T19:00', ['Sat, Jan 2']],
    ['Saturday 9am to Saturday 5pm', '2026-12-26T19:00', ['Sat, Jan 2']],
    ['next Sunday 9am to Monday 5pm', '2026-12-28T16:00', ['Sun, Jan 10', 'Mon, Jan 11']],
    ['next Sunday 9am to 5pm on Monday', '2026-12-28T16:00', ['Sun, Jan 10', 'Mon, Jan 11']],
    ['next Sunday to January 5', '2026-12-28T16:00', ['Sun, Jan 3', 'Mon, Jan 4', 'Tue, Jan 5']],
    ['Friday to December 28', '2026-12-28T16:00', ['Fri, Dec 25', 'Sat, Dec 26', 'Sun, Dec 27', 'Mon, Dec 28']],
    ['December 28 at 9am', '2026-12-28T16:00', ['Mon, Dec 28']],
  ])('lists the days of %s, said on %s', async (when, now, days) => {
    vi.setSystemTime(new Date(now));
    const { agenda } = await held.open(DAILY);
    expect(await agenda(when)).toEqual(days.map((day) => expect.stringContaining(day)));
  });

  it('says that a period has a day that does not come', async () => {
    vi.setSystemTime(new Date('2028-03-10T16:00'));
    const { call } = await held.open(DAILY);
    expect(await call('get_events_in_range', { when: 'Feb 28 to Feb 29' })).toEqual({ isError: true, text: expect.stringContaining('No "Feb 29" comes in the next year') });
  });

  it.each(['the 28th to the 2nd of January', 'January 5 to tomorrow'])('does not list the days of %s, which ends before it starts', async (when) => {
    const { call } = await held.open(DAILY);
    expect(await call('get_events_in_range', { when })).toEqual({ isError: true, text: expect.stringContaining(`"${when}" ends before it starts`) });
  });

  it.each(['January 25', 'January 26'])('starts on the next Saturday, from Saturday to %s', async (last) => {
    vi.setSystemTime(new Date('2026-12-27T16:00'));
    const { agenda } = await held.open(DAILY);
    expect((await agenda(`Saturday to ${last}`))[0]).toContain('Sat, Jan 2');
  });
});

describe('delete_event', () => {
  it.each([
    ['previous Tuesday', '20261222'],
    ['past Tuesday at 10am', '20261222'],
    ['Saturday', '20261226'],
    ['Saturday at 10am', '20270102'],
  ])('deletes the occurrence of %s', async (instanceDate, day) => {
    const { call } = await held.open(DAILY);
    expect(await call('delete_event', { uid: 'point', instanceDate })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toContain(`EXDATE;TZID=Europe/Paris:${day}T100000`);
  });
});
