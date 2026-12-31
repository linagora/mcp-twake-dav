import { afterEach, describe, expect, it } from 'vitest';
import { setUserClock } from '../../src/config/user-clock.js';

describe('setUserClock', () => {
  const machine = process.env.TZ;
  afterEach(() => {
    if (machine === undefined) delete process.env.TZ;
    else process.env.TZ = machine;
  });

  it.each([undefined, '', 'Paris', '+02:00'])('leaves the clock of the machine for %j', (timeZone) => {
    process.env.TZ = 'America/New_York';
    setUserClock(timeZone);
    expect(process.env.TZ).toBe('America/New_York');
  });
});
