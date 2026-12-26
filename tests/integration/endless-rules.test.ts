/**
 * An event whose rule gives no date, or too many of them, received by invitation or written by another calendar: the
 * tools answer, instead of looking for its next date without end.
 */

import { describe, expect, it } from 'vitest';
import { calendar, PARIS, useAgenda, vevent } from '../helpers/agenda.js';

// Saturday 26 December 2026 at 10:00 in Paris
const held = useAgenda(new Date('2026-12-26T09:00:00Z'));

const event = (start: string, ...lines: string[]) => calendar(PARIS, vevent(`DTSTART${start}`, 'DURATION:PT1H', 'SUMMARY:Point', ...lines));
const NO_DATE = event(';TZID=Europe/Paris:20270112T100000', 'RRULE:FREQ=DAILY;BYDAY=1MO');

describe('get_events_in_range', () => {
  it.each([
    ['the first Monday has no meaning in a daily rule', 'FREQ=DAILY;BYDAY=1MO', '20270112'],
    ['nor in one that goes on by a thousand days', 'FREQ=DAILY;INTERVAL=1000;BYDAY=1MO', '20270112'],
    ['ical.js does not count a negative day in a daily rule', 'FREQ=DAILY;BYMONTHDAY=-1', '20270112'],
    ['no 30 February', 'FREQ=HOURLY;BYMONTH=2;BYMONTHDAY=30', '20270112'],
    ['no fifth Monday in the February of an odd year', 'FREQ=MONTHLY;INTERVAL=24;BYDAY=5MO', '20270201'],
    ['no 25th working day in February, which ical.js looks for until the year 20000', 'FREQ=YEARLY;BYMONTH=2;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=25', '20270201'],
    ['the next date in billions of years', 'FREQ=DAILY;INTERVAL=1000000000000', '20270112'],
    ['a date a second for seven years', 'FREQ=SECONDLY', '20200101'],
  ])('answers: %s (%s)', async (_, rule, day) => {
    const { call } = await held.open(event(`:${day}T090000Z`, `RRULE:${rule}`));
    expect(await call('get_events_in_range', { when: '2027-01-10 to 2027-02-10' }))
      .toMatchObject({ isError: false, text: expect.stringContaining('The rule of the series "Point" (point) could not be followed') });
    // A second at most, and more on a busy machine
  }, 60_000);

  it('answers when the rule of a time zone gives no date', async () => {
    const { call } = await held.open(event(';TZID=Europe/Paris:20270112T100000').replace('RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'RRULE:FREQ=DAILY;BYDAY=1SU'));
    expect(await call('get_events_in_range', { when: '2027-01-10 to 2027-01-20' }))
      .toMatchObject({ isError: false, text: expect.stringContaining('The event point.ics could not be read.') });
  });

  // 2100 is not a leap year
  it('still finds a date that comes after eight years, hour by hour', async () => {
    const { agenda } = await held.open(event(':20960229T230000Z', 'RRULE:FREQ=HOURLY;BYMONTH=2;BYMONTHDAY=29;COUNT=2'));
    expect(await agenda('2104-02-25 to 2104-03-05')).toEqual(['Point: Fri, Feb 29, 1:00 AM - 2:00 AM (Europe/Paris)']);
  }, 60_000);

  it('still lists a series that counts its weeks in seconds', async () => {
    const { agenda } = await held.open(event(':20270112T090000Z', 'RRULE:FREQ=SECONDLY;INTERVAL=604800'));
    expect(await agenda('2027-01-18 to 2027-01-24')).toEqual(['Point: Tue, Jan 19, 10:00 AM - 11:00 AM (Europe/Paris)']);
  });

  it('still reads the time zones of Outlook, which start in 1601', async () => {
    const { agenda } = await held.open(event(';TZID=Europe/Paris:20270112T100000', 'RRULE:FREQ=WEEKLY').replaceAll('DTSTART:1970', 'DTSTART:1601'));
    expect(await agenda('2027-04-05 to 2027-04-11')).toEqual(['Point: Tue, Apr 6, 10:00 AM - 11:00 AM (Europe/Paris)']);
  });
});

describe('the tools that change a series', () => {
  it.each([
    ['update_event', { start: '2027-01-13T10:00:00+01:00' }, 'ask the user to change it in the Twake Calendar web app.'],
    ['update_event', { start: '2027-01-14T10:00:00+01:00', instanceDate: '2027-01-13' }, 'No occurrence of "Point"'],
    ['delete_event', { instanceDate: '2027-01-13' }, 'No occurrence of "Point"'],
  ])('answer when its rule gives no date: %s %o', async (tool, args, answer) => {
    const { call } = await held.open(NO_DATE);
    expect(await call(tool, { uid: 'point', ...args })).toMatchObject({ isError: true, text: expect.stringContaining(answer) });
    expect(held.stored).toBe(NO_DATE);
  });
});
