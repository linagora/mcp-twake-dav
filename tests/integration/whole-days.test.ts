/**
 * An event on whole days: the days in the agenda are the ones the user approved, however the dates are written and
 * wherever this process runs.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { calendar, PARIS, useAgenda, vevent } from '../helpers/agenda.js';

// Saturday 26 December 2026 at 10:00 in Paris
const held = useAgenda(new Date('2026-12-26T09:00:00Z'));

afterEach(() => void vi.unstubAllEnvs());

const ZONES = ['Europe/Paris', 'UTC', 'America/New_York', 'Pacific/Auckland'];
const DAY_OFF = calendar(vevent('SUMMARY:Congé', 'DTSTART;VALUE=DATE:20270105', 'DTEND;VALUE=DATE:20270106'));
const WEEKLY = calendar(vevent('SUMMARY:Congé', 'DTSTART;VALUE=DATE:20270105', 'DTEND;VALUE=DATE:20270106', 'RRULE:FREQ=WEEKLY'));

describe.each(ZONES)('create_event, by a process in %s', (processZone) => {
  it.each([
    ['2027-01-12', '2027-01-13'],
    ['2027-01-12T00:00:00', '2027-01-13T00:00:00'],
    ['2027-01-12T00:00:00+01:00', '2027-01-13T00:00:00+01:00'],
    ['2027-01-12T00:00:00Z', '2027-01-13T00:00:00Z'],
    ['January 12', 'January 13'],
    ['le 12 janvier', 'le 13 janvier'],
  ])('writes the day approved: %s to %s', async (start, end) => {
    vi.stubEnv('TZ', processZone);
    const { call } = await held.open('');
    expect(await call('create_event', { title: 'Congé', start, end, allDay: true })).toMatchObject({ isError: false });
    expect(held.prompts[0]).toContain('When: 2027-01-12 (all day)');
    expect(held.vevents()[0]).toEqual(expect.arrayContaining(['DTSTART;VALUE=DATE:20270112', 'DTEND;VALUE=DATE:20270113']));
  });
});

describe.each(ZONES)('update_event, by a process in %s', (processZone) => {
  const NEW_DAYS = { start: '2027-01-06T00:00:00+01:00', end: '2027-01-08T23:59:59+01:00' };

  it.each([
    ['an event', DAY_OFF, {}, 0],
    ['a series', WEEKLY, {}, 0],
    ['an occurrence', WEEKLY, { instanceDate: '2027-01-05' }, 1],
  ])('gives %s the days approved', async (_case, ics, which, written) => {
    vi.stubEnv('TZ', processZone);
    const { call } = await held.open(ics);
    const { isError, text } = await call('update_event', { uid: 'point', ...which, ...NEW_DAYS });
    expect({ isError, text }).toEqual({ isError: false, text: expect.stringContaining('Changes: start: 2027-01-06, end: 2027-01-08') });
    expect(held.prompts[0]).toContain('start → 2027-01-06\nend → 2027-01-08');
    expect(held.vevents()[written]).toEqual(expect.arrayContaining(['DTSTART;VALUE=DATE:20270106', 'DTEND;VALUE=DATE:20270109']));
  });
});

describe('update_event on whole days, in Paris', () => {
  beforeEach(() => void vi.stubEnv('TZ', 'Europe/Paris'));

  it.each([
    ['a start after the last day', { start: '2027-01-06' }, 'New start time is after the existing end time. Please also update the end time.'],
    ['an end on the first day', { end: '2027-01-05' }, 'End date must be after start date. Start: 2027-01-05, End: 2027-01-05. For whole days, the end is the day after the last one: 2027-01-06 for 2027-01-05 alone'],
  ])('refuses %s of an event', async (_case, times, problem) => {
    const { call } = await held.open(DAY_OFF);
    expect(await call('update_event', { uid: 'point', ...times })).toEqual({ isError: true, text: problem });
    expect(held.prompts).toEqual([]);
  });

  it('reads the days of an occurrence that is alone on whole days in its series', async () => {
    const { call } = await held.open(calendar(
      PARIS,
      vevent('SUMMARY:Point', 'DTSTART;TZID=Europe/Paris:20270105T100000', 'DTEND;TZID=Europe/Paris:20270105T110000', 'RRULE:FREQ=WEEKLY'),
      vevent('SUMMARY:Séminaire', 'RECURRENCE-ID;TZID=Europe/Paris:20270112T100000', 'DTSTART;VALUE=DATE:20270112', 'DTEND;VALUE=DATE:20270113'),
    ));
    await call('update_event', { uid: 'point', instanceDate: '2027-01-12', end: '2027-01-13T18:00' });
    expect(held.prompts[0]).toContain('end → 2027-01-13');
    expect(held.vevents()[1]).toEqual(expect.arrayContaining(['DTSTART;VALUE=DATE:20270112', 'DTEND;VALUE=DATE:20270114']));
  });
});

describe('create_event on whole days, in Paris', () => {
  beforeEach(() => void vi.stubEnv('TZ', 'Europe/Paris'));

  it.each([
    ['2027-01-12T00:00:00', '2027-01-12T23:59:59', '2027-01-12', '20270113'],
    ['2027-01-12T00:00:00+01:00', '2027-01-14T23:59:59+01:00', '2027-01-12 → 2027-01-14', '20270115'],
    ['le 12 janvier', 'le 12 janvier à 18h', '2027-01-12', '20270113'],
  ])('counts the day an end with a time is on: %s to %s', async (start, end, days, dtend) => {
    const { call } = await held.open('');
    expect(await call('create_event', { title: 'Congé', start, end, allDay: true })).toMatchObject({ isError: false });
    expect(held.prompts[0]).toContain(`When: ${days} (all day)`);
    expect(held.vevents()[0]).toEqual(expect.arrayContaining(['DTSTART;VALUE=DATE:20270112', `DTEND;VALUE=DATE:${dtend}`]));
  });

  it('says in days what was written', async () => {
    const { call } = await held.open('');
    const { text } = await call('create_event', { title: 'Congé', start: '2027-01-12', end: '2027-01-15', allDay: true });
    expect(text).toContain('When: 2027-01-12 → 2027-01-14 (all day)');
    expect(text).not.toMatch(/^(Start|End):/m);
  });

  it('lasts one day when its end cannot be read', async () => {
    const { call } = await held.open('');
    await call('create_event', { title: 'Congé', start: '2027-01-12', end: 'same day', allDay: true });
    expect(held.prompts[0]).toContain('When: 2027-01-12 (all day)');
    expect(held.vevents()[0]).toEqual(expect.arrayContaining(['DTSTART;VALUE=DATE:20270112', 'DTEND;VALUE=DATE:20270113']));
  });

  it('refuses an end that is not after the start, and says which day to give', async () => {
    const { call } = await held.open('');
    const { isError, text } = await call('create_event', { title: 'Congé', start: '2027-01-12', end: '2027-01-12', allDay: true });
    expect(isError).toBe(true);
    expect(text).toBe('End date must be after start date. Start: 2027-01-12, End: 2027-01-12. For whole days, the end is the day after the last one: 2027-01-13 for 2027-01-12 alone');
    expect(held.prompts).toEqual([]);
  });

  it.each([
    ['a day of 23 hours', '2027-03-27', '2027-03-28T23:59', '2027-03-27 → 2027-03-28', '20270329'],
    ['a day of 25 hours', '2027-10-31', '2027-10-31T23:59', '2027-10-31', '20271101'],
  ])('ends on %s, when the clocks change', async (_case, start, end, days, dtend) => {
    const { call } = await held.open('');
    expect(await call('create_event', { title: 'Congé', start, end, allDay: true })).toMatchObject({ isError: false });
    expect(held.prompts[0]).toContain(`When: ${days} (all day)`);
    expect(held.vevents()[0]).toContain(`DTEND;VALUE=DATE:${dtend}`);
  });
});

it.each([
  ['today', 'tomorrow', '2026-12-26'],
  ['Friday', '2027-01-02', '2027-01-01'],
])('create_event takes "%s" on the calendar of the user, by a process where it is still Friday', async (start, end, day) => {
  vi.stubEnv('TZ', 'Pacific/Pago_Pago');
  const { call } = await held.open('');
  expect(await call('create_event', { title: 'Congé', start, end, allDay: true })).toMatchObject({ isError: false });
  expect(held.prompts[0]).toContain(`When: ${day} (all day)`);
});

describe('update_event at given hours, in Paris', () => {
  beforeEach(() => void vi.stubEnv('TZ', 'Europe/Paris'));

  it('refuses an end given alone that is not after the start of the event', async () => {
    const { call } = await held.open(calendar(vevent('SUMMARY:Point', 'DTSTART:20270105T090000Z', 'DTEND:20270105T100000Z')));
    expect(await call('update_event', { uid: 'point', end: '2027-01-05T09:30' })).toEqual({
      isError: true,
      text: 'End date must be after start date. Start: 2027-01-05 10:00, End: 2027-01-05 09:30',
    });
    expect(held.prompts).toEqual([]);
  });
});
