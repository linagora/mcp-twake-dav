/**
 * The start of a series is an occurrence even when its rule does not give it: the tools list it as Twake Calendar does,
 * for the series that other calendars write.
 */

import { describe, expect, it } from 'vitest';
import { calendar, PARIS, useAgenda, vevent } from '../helpers/agenda.js';

// Saturday 26 December 2026 at 10:00 in Paris
const held = useAgenda(new Date('2026-12-26T09:00:00Z'));

/** An event on Wednesday 6 January 2027, from 10:00 to 11:00 in Paris */
const series = (...lines: string[]) =>
  calendar(PARIS, vevent('DTSTART;TZID=Europe/Paris:20270106T100000', 'DTEND;TZID=Europe/Paris:20270106T110000', 'SUMMARY:Point', ...lines));
const at = (day: string) => `Point: ${day}, 10:00 AM - 11:00 AM (Europe/Paris)`;

describe('the start of a series', () => {
  it.each([
    ['ends before it', 'FREQ=WEEKLY;BYDAY=WE;UNTIL=20260429T080000Z', ['Wed, Jan 6']],
    ['gives other days', 'FREQ=WEEKLY;BYDAY=FR', ['Wed, Jan 6', 'Fri, Jan 8', 'Fri, Jan 15']],
    ['gives it', 'FREQ=WEEKLY;BYDAY=WE,FR', ['Wed, Jan 6', 'Fri, Jan 8', 'Wed, Jan 13', 'Fri, Jan 15']],
    ['gives other days, and counts', 'FREQ=WEEKLY;BYDAY=FR;COUNT=2', ['Wed, Jan 6', 'Fri, Jan 8']],
    ['counts one day', 'FREQ=WEEKLY;BYDAY=FR;COUNT=1', ['Wed, Jan 6']],
    ['counts for centuries', 'FREQ=WEEKLY;BYDAY=FR;COUNT=20000', ['Wed, Jan 6', 'Fri, Jan 8', 'Fri, Jan 15']],
    ['gives it, and counts', 'FREQ=WEEKLY;BYDAY=WE,FR;COUNT=2', ['Wed, Jan 6', 'Fri, Jan 8']],
  ])('is listed when its rule %s: %s', async (_, rule, days) => {
    const { agenda } = await held.open(series(`RRULE:${rule}`));
    expect(await agenda('2027-01-04 to 2027-01-17')).toEqual(days.map(at));
  });

  it.each([
    ['cannot be read', 'FREQ=WEEKLY;UNTIL=INVALID DATE'],
    ['gives no date', 'FREQ=DAILY;BYDAY=1MO'],
  ])('is listed when its rule %s (%s), and the tools say what they leave out', async (_, rule) => {
    const { call, agenda } = await held.open(series(`RRULE:${rule}`));
    expect(await agenda('2027-01-04 to 2027-01-17')).toEqual([at('Wed, Jan 6')]);
    expect(await call('get_events_in_range', { when: '2027-02-01 to 2027-02-28' }))
      .toEqual({ isError: false, text: expect.stringContaining('The rule of the series "Point" (point) could not be followed: the occurrences it gives after the start are not listed. Please ask the user to change it in the Twake Calendar web app.') });
    expect(await call('get_events_in_range', { when: '2027-01-01 to 2027-01-04' }))
      .toEqual({ isError: false, text: expect.not.stringContaining('Warning') });
  });

  it.each([
    ['FREQ=WEEKLY;BYDAY=WE', 'EXDATE;TZID=Europe/Paris:20270106T100000', ['Wed, Jan 13']],
    ['FREQ=WEEKLY;BYDAY=FR', 'EXDATE;TZID=Europe/Paris:20270106T100000', ['Fri, Jan 8', 'Fri, Jan 15']],
    ['FREQ=WEEKLY;BYDAY=FR', 'EXDATE:20270106T090000Z', ['Fri, Jan 8', 'Fri, Jan 15']],
    ['FREQ=WEEKLY;BYDAY=FR', 'EXDATE;VALUE=DATE:20270106', ['Fri, Jan 8', 'Fri, Jan 15']],
    ['FREQ=WEEKLY;UNTIL=INVALID DATE', 'EXDATE;VALUE=DATE:20270106', []],
  ])('is not listed once it is deleted, with the rule %s and %s', async (rule, exdate, days) => {
    const { agenda } = await held.open(series(`RRULE:${rule}`, exdate));
    expect(await agenda('2027-01-04 to 2027-01-17')).toEqual(days.map(at));
  });

  it.each(['FREQ=WEEKLY;BYDAY=FR;COUNT=1', 'FREQ=WEEKLY;UNTIL=INVALID DATE'])('is listed where it was moved, and there alone: %s', async (rule) => {
    const { agenda } = await held.open(calendar(
      PARIS,
      vevent('DTSTART;TZID=Europe/Paris:20270106T100000', 'DTEND;TZID=Europe/Paris:20270106T110000', 'SUMMARY:Point', `RRULE:${rule}`),
      vevent('RECURRENCE-ID;TZID=Europe/Paris:20270106T100000', 'DTSTART;TZID=Europe/Paris:20270107T100000', 'DTEND;TZID=Europe/Paris:20270107T110000', 'SUMMARY:Point'),
    ));
    expect(await agenda('2027-01-04 to 2027-01-17')).toContain(at('Thu, Jan 7'));
    expect(await agenda('2027-01-04 to 2027-01-17')).not.toContain(at('Wed, Jan 6'));
  });

  // Some calendars add to a birthday the date of the birth. 15 January is also the Friday that COUNT leaves out
  it.each([
    ['FREQ=WEEKLY;BYDAY=FR;COUNT=2', ['Tue, Jan 5', 'Wed, Jan 6', 'Fri, Jan 8', 'Tue, Jan 12', 'Fri, Jan 15']],
    ['FREQ=WEEKLY;UNTIL=INVALID DATE', ['Tue, Jan 5', 'Wed, Jan 6', 'Tue, Jan 12', 'Fri, Jan 15']],
  ])('is listed in its place among the dates added to the rule %s', async (rule, days) => {
    const { agenda } = await held.open(series(`RRULE:${rule}`, 'RDATE;TZID=Europe/Paris:20270112T100000,20270115T100000,20270105T100000'));
    expect(await agenda('2027-01-04 to 2027-01-17')).toEqual(days.map(at));
    expect(await agenda('2027-01-04 to 2027-01-05')).toEqual([at('Tue, Jan 5')]);
  });

  it('is listed on whole days', async () => {
    const { agenda } = await held.open(calendar(vevent('DTSTART;VALUE=DATE:20270106', 'DTEND;VALUE=DATE:20270107', 'SUMMARY:Point', 'RRULE:FREQ=WEEKLY;BYDAY=FR')));
    expect(await agenda('2027-01-04 to 2027-01-17')).toEqual(['Wed, Jan 6', 'Fri, Jan 8', 'Fri, Jan 15'].map((day) => `Point: ${day} (all day)`));
  });
});

describe('the other tools', () => {
  it('check_availability counts the start of a series', async () => {
    const { call } = await held.open(series('RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20260429T080000Z'));
    expect(await call('check_availability', { start: '2027-01-06T10:30:00+01:00', end: '2027-01-06T10:45:00+01:00' }))
      .toEqual({ isError: false, text: expect.stringContaining('1. Wed, Jan 6, 10:30 AM - 10:45 AM') });
  });

  it.each([
    ['the start and the date after it', 'BYDAY=FR', '20270106T100000,20270108T100000', '2027-01-04', '2027-01-10'],
    ['a date after a day that the series does not have', 'BYDAY=WE', '20270112T100000,20270113T100000', '2027-01-11', '2027-01-17'],
  ])('check_availability leaves out, once deleted, %s', async (_, days, deleted, start, end) => {
    const { call } = await held.open(series(`RRULE:FREQ=WEEKLY;${days}`, `EXDATE;TZID=Europe/Paris:${deleted}`));
    expect(await call('check_availability', { start: `${start}T00:00:00+01:00`, end: `${end}T00:00:00+01:00` }))
      .toEqual({ isError: false, text: expect.stringContaining('You are free') });
  });

  it('delete_event deletes the start of a series, and it alone', async () => {
    const { call, agenda } = await held.open(series('RRULE:FREQ=WEEKLY;BYDAY=FR'));
    expect(await call('delete_event', { uid: 'point', instanceDate: '2027-01-06' })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toContain('EXDATE;TZID=Europe/Paris:20270106T100000');
    expect(await agenda('2027-01-04 to 2027-01-17')).toEqual(['Fri, Jan 8', 'Fri, Jan 15'].map(at));
  });

  it.each(['FREQ=WEEKLY;UNTIL=INVALID DATE', 'FREQ=DAILY;BYDAY=1MO'])('delete_event deletes it when the rule cannot be followed: %s', async (rule) => {
    const { call, agenda } = await held.open(series(`RRULE:${rule}`));
    expect(await call('delete_event', { uid: 'point', instanceDate: '2027-01-06' })).toMatchObject({ isError: false });
    expect(held.vevents()[0]).toContain('EXDATE;TZID=Europe/Paris:20270106T100000');
    expect(await agenda('2027-01-04 to 2027-01-17')).toEqual([]);
  });

  it('a rule that cannot be followed is said once', async () => {
    const { call } = await held.open(series('RRULE:FREQ=WEEKLY;UNTIL=INVALID DATE'));
    const { text } = await call('delete_event', { uid: 'point', instanceDate: '2027-01-13' });
    expect(text.match(/could not be followed/g)).toHaveLength(1);
  });
});
