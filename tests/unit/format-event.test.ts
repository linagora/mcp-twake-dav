/**
 * formatEvent: how one event reads in a list, and whole (get_event)
 */

import { describe, it, expect } from 'vitest';
import { formatEvent } from '../../src/tools/calendar/utils.js';
import type { EventDTO } from '../../src/types/dtos.js';

const event = (fields: Partial<EventDTO> = {}): EventDTO => ({
  uid: 'e1',
  summary: 'Kickoff',
  description: undefined,
  startDate: new Date('2026-11-10T09:00:00Z'),
  endDate: new Date('2026-11-10T10:00:00Z'),
  location: undefined,
  attendees: [],
  attendeeDetails: [],
  organizer: undefined,
  categories: [],
  link: undefined,
  timezone: undefined,
  status: undefined,
  isRecurring: false,
  allDay: false,
  recurrenceRule: undefined,
  url: '/calendars/u1/Perso/e1.ics',
  etag: undefined,
  _raw: '',
  ...fields,
});

describe('formatEvent', () => {
  it('cuts a description longer than 500 characters, and says how much is left and where to read it', () => {
    const description = `${'a'.repeat(499)}bcd`;

    const text = formatEvent(event({ description }), 'UTC');

    expect(text).toContain(`  Description:\n    ${'a'.repeat(499)}b…\n    [2 more characters: get_event gives the whole description]`);
    expect(text).not.toContain('bc');
  });

  it('counts an emoji as one character, and never cuts one in two', () => {
    const family = '👩‍👩‍👧';

    const text = formatEvent(event({ description: `${'a'.repeat(499)}${family}xyz` }), 'UTC');

    expect(text).toContain(`    ${'a'.repeat(499)}${family}…\n    [3 more characters: get_event gives the whole description]`);
  });

  it('reads a run of blank lines as one, and leaves no spaces on a blank line', () => {
    const text = formatEvent(event({ description: 'Join the call:\r\n\r\n  \r\n\r\nhttps://visio.example.com/abc\n\nAgenda' }), 'UTC');

    expect(text).toContain('  Description:\n    Join the call:\n\n    https://visio.example.com/abc\n\n    Agenda');
  });

  it('shows no description line for a description of blanks', () => {
    expect(formatEvent(event({ description: ' \n ' }), 'UTC')).not.toContain('Description');
  });
});
