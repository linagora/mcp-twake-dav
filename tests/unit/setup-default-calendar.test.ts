/**
 * The default calendar step of `mcp-twake-dav setup`: the user's main calendar, which the server
 * names, a calendar by its name, or every calendar.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as readline from 'node:readline/promises';
import { PassThrough, Writable } from 'node:stream';
import type { DAVCalendar } from 'tsdav';
import { askDefaultCalendar } from '../../src/cli/setup.js';

/** A readline that answers each question with the next of `answers`, once it is asked */
function scripted(answers: string[]): readline.Interface {
  const input = new PassThrough();
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (String(chunk).includes('Choose [')) setImmediate(() => input.write(`${answers.shift() ?? ''}\n`));
      done();
    },
  });
  return readline.createInterface({ input, output, terminal: false });
}

const calendars = [
  { url: 'https://dav.example.com/calendars/u1/agenda/', displayName: 'Agenda' },
  { url: 'https://dav.example.com/calendars/u1/holidays/', displayName: 'Holidays' },
] as DAVCalendar[];

describe('the default calendar step of setup', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers the main calendar first, and writes no default for it: the server names it', async () => {
    expect(await askDefaultCalendar(scripted(['1']), calendars)).toBeUndefined();
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('1. (Main calendar)');
  });

  it('writes the name of the calendar chosen', async () => {
    expect(await askDefaultCalendar(scripted(['3']), calendars)).toBe('Holidays');
  });

  it('writes "all" for (All), which reads every calendar by default', async () => {
    expect(await askDefaultCalendar(scripted(['4']), calendars)).toBe('all');
  });
});
