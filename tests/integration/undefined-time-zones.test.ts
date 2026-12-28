/**
 * Some calendars name a time zone without defining it in the file, as RFC 5545 asks: the tools then read its times on
 * the clocks of that time zone, as Twake Calendar's server does, and not on those of their own process.
 */

import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type { DAVCalendarObject } from 'tsdav';
import { getEventsWithRecurrenceExpansion } from '../../src/tools/calendar/utils.js';
import { calendar, useAgenda, vevent } from '../helpers/agenda.js';

// Saturday 26 December 2026 at 10:00 in Paris
const held = useAgenda(new Date('2026-12-26T09:00:00Z'));

/** An event of one hour, and the lines given */
const at = (zone: string, start: string, end: string, ...lines: string[]) =>
  calendar(vevent('SUMMARY:Point', `DTSTART;TZID=${zone}:${start}`, `DTEND;TZID=${zone}:${end}`, ...lines));

describe('a time zone that the file does not define', () => {
  it.each([
    ['Asia/Bangkok', '20270105', 'Tue, Jan 5, 10:00 AM - 11:00 AM'],
    ['Etc/UTC', '20270105', 'Tue, Jan 5, 5:00 PM - 6:00 PM'],
    ['America/New_York', '20270105', 'Tue, Jan 5, 10:00 PM - 11:00 PM'],
    // the clocks have changed in New York, and not yet in Paris: until 2006, they changed in April
    ['America/New_York', '20270315', 'Mon, Mar 15, 9:00 PM - 10:00 PM'],
    ['America/New_York', '20060320', 'Mon, Mar 20, 10:00 PM - 11:00 PM'],
    ['America/New_York', '20500715', 'Fri, Jul 15, 10:00 PM - 11:00 PM'],
  ])('gives the time of an event at 16:00 in %s, on %s', async (zone, day, time) => {
    const { agenda } = await held.open(at(zone, `${day}T160000`, `${day}T170000`));
    const date = day.replace(/(....)(..)(..)/, '$1-$2-$3');
    expect(await agenda(`${date} to ${date}`)).toEqual([`Point: ${time} (Europe/Paris)`]);
  });
});

describe('a series in a time zone that the file does not define', () => {
  const EXCEPTION = [
    'RECURRENCE-ID;TZID=America/New_York:20270322T090000', 'SUMMARY:Later',
    'DTSTART;TZID=America/New_York:20270322T110000', 'DTEND;TZID=America/New_York:20270322T120000',
  ];

  it('follows the clocks of its time zone', async () => {
    const mondays = at('America/New_York', '20270308T090000', '20270308T100000', 'RRULE:FREQ=WEEKLY;COUNT=5', 'EXDATE;TZID=America/New_York:20270329T090000');
    const { agenda } = await held.open(mondays.replace('END:VCALENDAR', [...vevent(...EXCEPTION), 'END:VCALENDAR'].join('\r\n')));
    expect(await agenda('2027-03-01 to 2027-04-10')).toEqual([
      'Point: Mon, Mar 8, 3:00 PM - 4:00 PM (Europe/Paris)',
      'Point: Mon, Mar 15, 2:00 PM - 3:00 PM (Europe/Paris)',
      'Later: Mon, Mar 22, 4:00 PM - 5:00 PM (Europe/Paris)',
      'Point: Mon, Apr 5, 3:00 PM - 4:00 PM (Europe/Paris)',
    ]);
  });

  it('is moved on the clocks of its time zone', async () => {
    const { call, agenda } = await held.open(at('Asia/Bangkok', '20270105T160000', '20270105T170000', 'RRULE:FREQ=WEEKLY;COUNT=2'));
    expect(await call('update_event', { uid: 'point', start: '2027-01-05T11:00:00+01:00' })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toEqual(expect.arrayContaining(['DTSTART;TZID=Asia/Bangkok:20270105T170000', 'DTEND;TZID=Asia/Bangkok:20270105T180000']));
    expect(await agenda('2027-01-04 to 2027-01-17')).toEqual(['Jan 5', 'Jan 12'].map((day) => `Point: Tue, ${day}, 11:00 AM - 12:00 PM (Europe/Paris)`));
  });

  // ical.js knows UTC by its name: like the series that this server wrote in UTC, it gets the time zone of the user
  it('is moved to the time zone of the user when it is in UTC', async () => {
    const { call } = await held.open(at('UTC', '20270105T090000', '20270105T100000', 'RRULE:FREQ=WEEKLY;COUNT=2'));
    expect(await call('update_event', { uid: 'point', start: '2027-01-05T11:00:00+01:00' })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toContain('DTSTART;TZID=Europe/Paris:20270105T110000');
  });

  // Another calendar may define the same name for its own years only, or wrongly
  it('is not read with the definition of another file', () => {
    const wrong = [
      'BEGIN:VTIMEZONE', 'TZID:Asia/Bangkok',
      'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'END:STANDARD',
      'END:VTIMEZONE',
    ];
    const files = [
      at('Asia/Bangkok', '20270105T160000', '20270105T170000', 'RRULE:FREQ=WEEKLY;COUNT=2'),
      calendar(wrong, vevent('SUMMARY:Other', 'DTSTART;TZID=Asia/Bangkok:20270106T160000', 'DTEND;TZID=Asia/Bangkok:20270106T170000')).replace('UID:point', 'UID:other'),
    ].map((data, i) => ({ url: `/calendars/u1/Perso/${i}.ics`, etag: '', data }) as DAVCalendarObject);
    const range = { start: '2027-01-04T00:00:00Z', end: '2027-01-17T00:00:00Z' };
    const starts = (objects: DAVCalendarObject[]) =>
      getEventsWithRecurrenceExpansion(objects, range, pino({ level: 'silent' })).map(({ startDate }) => startDate.toISOString());
    const expected = ['2027-01-05T09:00:00.000Z', '2027-01-06T07:00:00.000Z', '2027-01-12T09:00:00.000Z'];
    expect(starts(files)).toEqual(expected);
    expect(starts(files.reverse())).toEqual(expected);
  });
});

describe('the other tools, with a time zone that the file does not define', () => {
  const invitation = at('Asia/Bangkok', '20270105T160000', '20270105T170000', 'ORGANIZER:mailto:bob@example.com', 'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:alice@example.com');

  it.each([
    ['list_invitations', {}, '1/5/2027, 10:00:00 AM - 1/5/2027, 11:00:00 AM'],
    ['check_availability', { start: '2027-01-05T00:00:00+01:00', end: '2027-01-06T00:00:00+01:00' }, 'Tue, Jan 5, 10:00 AM - 11:00 AM'],
  ])('%s gives the time of an event', async (name, args, time) => {
    const { call } = await held.open(invitation);
    expect(await call(name, args)).toEqual({ isError: false, text: expect.stringContaining(time) });
  });
});
