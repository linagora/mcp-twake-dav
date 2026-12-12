/**
 * The settings the server starts with, as the environment gives them
 */

import { describe, it, expect } from 'vitest';
import { envSchema } from '../../src/config/schema.js';

const ENV = { DAV_URL: 'https://dav.example.com', DAV_USERNAME: 'jdoe', DAV_PASSWORD: 'p' };

describe('DAV_CALENDARS', () => {
  it('lets the tools that read see every calendar, unless set to "mine"', () => {
    expect(envSchema.parse(ENV).DAV_CALENDARS).toBe('all');
    expect(envSchema.parse({ ...ENV, DAV_CALENDARS: 'mine' }).DAV_CALENDARS).toBe('mine');
  });

  it('refuses any other value, so that a typo does not read every calendar', () => {
    expect(envSchema.safeParse({ ...ENV, DAV_CALENDARS: 'own' }).success).toBe(false);
  });

  it('refuses at start, with "mine", a default group that takes in calendars that are not yours', () => {
    for (const group of ['writable', 'shared-write', 'read-only', 'Readonly']) {
      const parsed = envSchema.safeParse({ ...ENV, DAV_CALENDARS: 'mine', DAV_DEFAULT_CALENDAR: group });
      expect(parsed.success, group).toBe(false);
      expect(JSON.stringify(parsed.error?.issues), group).toContain('which DAV_CALENDARS=mine does not read');
    }
    for (const fine of ['mine', 'all', 'Agenda']) {
      expect(envSchema.safeParse({ ...ENV, DAV_CALENDARS: 'mine', DAV_DEFAULT_CALENDAR: fine }).success, fine).toBe(true);
    }
    expect(envSchema.safeParse({ ...ENV, DAV_DEFAULT_CALENDAR: 'writable' }).success).toBe(true);
  });
});
