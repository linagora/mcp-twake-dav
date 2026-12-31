/**
 * DAV_TOKEN_COMMAND: a server refuses a token before its end once the session it came
 * from is over. The command must run again, once, and the refused request be sent again.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import pino from 'pino';
import type { Config } from '../../src/config/schema.js';
import { calendarObjects, startFakeDav, type DavRequest, type FakeDav } from '../helpers/fake-dav.js';

const logger = pino({ level: 'silent' });
const ical = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20261103T100000Z\r\nDURATION:PT1H\r\nSUMMARY:Budget\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
const november = { when: '2026-11-01 to 2026-11-30' };
const newEvent = { title: 'x', start: '2026-11-03T10:00:00Z', end: '2026-11-03T11:00:00Z' };
const EXPIRED = 'Your session has expired: sign in again.';

describe('a token refused before its end', () => {
  let dir: string;
  let dav: FakeDav;
  let config: Config;
  /** The only token the server accepts */
  let accepted: string;

  /** What the command prints from now on; without a token, it fails and says why */
  const commandGives = (token: string) => writeFileSync(join(dir, 'token'), token);
  const commandRuns = () => readFileSync(join(dir, 'runs'), 'utf8').length;
  const isRefused = (req: DavRequest) => req.headers.authorization !== `Bearer ${accepted}`;  const answer = (req: DavRequest) => {
    if (isRefused(req)) return { status: 401 };
    if (req.method === 'REPORT') return calendarObjects([{ href: '/calendars/u1/Perso/a.ics', ical }]);
    return req.method === 'PUT' ? { status: 201 } : null;
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dav-token-'));
    writeFileSync(join(dir, 'runs'), '');
    writeFileSync(join(dir, 'command.mjs'), `
      import { appendFileSync, readFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(join(dir, 'runs'))}, '.');
      const token = readFileSync(${JSON.stringify(join(dir, 'token'))}, 'utf8');
      if (!token) { console.error(${JSON.stringify(EXPIRED)}); process.exit(1); }
      console.log(JSON.stringify({ access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 }));
    `);
    accepted = 'first';
    commandGives('first');
    dav = await startFakeDav();
    dav.handler = answer;
    config = { DAV_URL: dav.url, DAV_AUTH_METHOD: 'command', DAV_TOKEN_COMMAND: `"${process.execPath}" "${join(dir, 'command.mjs')}"` } as Config;
    // the provider of the command lives as long as the server: a new one for each test
    vi.resetModules();
  });

  afterEach(async () => {
    await dav.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A server connected with the first token. */
  async function connected() {
    const { createDualClients } = await import('../../src/caldav/client.js');
    const { CalendarService } = await import('../../src/caldav/calendar-service.js');
    const { AddressBookService } = await import('../../src/caldav/addressbook-service.js');
    const { createServer } = await import('../../src/server.js');
    const clients = await createDualClients(config, logger);
    const server = createServer(new CalendarService(clients.caldav, logger, config), new AddressBookService(clients.carddav, logger), logger, undefined, undefined, undefined, { DAV_APPROVAL: 'client' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'test', version: '1' }, { capabilities: {} });
    await client.connect(clientTransport);
    expect(commandRuns()).toBe(1);
    dav.requests.length = 0;
    return async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      return { isError: result.isError ?? false, text: (result as { content: Array<{ text: string }> }).content[0].text };
    };
  }

  /** The session of the first token ends at the server; the command has another token. */
  const endSession = () => {
    accepted = 'second';
    commandGives('second');
  };

  it('is replaced, and the refused read is sent again', async () => {
    const call = await connected();
    endSession();
    const read = await call('get_events_in_range', november);
    expect(read).toMatchObject({ isError: false, text: expect.stringContaining('Budget') });
    expect(dav.requests.filter(isRefused).length).toBeGreaterThan(0);
    dav.requests.length = 0;
    expect((await call('get_events_in_range', november)).isError).toBe(false);
    expect(dav.requests.filter(isRefused)).toHaveLength(0);
    expect(commandRuns()).toBe(2);
  });

  it('does not make a write twice', async () => {
    const call = await connected();
    dav.handler = (req) => {
      if (req.method === 'PUT' && accepted === 'first') endSession();
      return answer(req);
    };
    expect(await call('create_event', newEvent)).toMatchObject({ isError: false });
    const writes = dav.requests.filter((r) => r.method === 'PUT');
    expect(writes.map((r) => r.headers.authorization)).toEqual(['Bearer first', 'Bearer second']);
    expect(writes[1].body).toBe(writes[0].body);
    expect(writes[1].url).toBe(writes[0].url);
  });

  it('is replaced once for the requests refused together, even when an answer comes late', async () => {
    const call = await connected();
    endSession();
    let secondTokenSeen = () => {};
    const afterReplacement = new Promise<void>((resolve) => { secondTokenSeen = resolve; });
    let refusals = 0;
    dav.handler = (req) => {
      if (!isRefused(req)) secondTokenSeen();
      else if (refusals++ > 0) return afterReplacement.then(() => ({ status: 401 }));
      return answer(req);
    };
    const reads = await Promise.all(Array.from({ length: 4 }, () => call('list_calendars', {})));
    expect(reads.map((r) => r.isError)).toEqual([false, false, false, false]);
    expect(refusals).toBeGreaterThan(1);
    expect(commandRuns()).toBe(2);
  });

  it.each([
    ['the command gives the same one again', 'first', ['Bearer first']],
    ['the next one is refused too', 'second', ['Bearer first', 'Bearer second']],
  ])('is reported when %s', async (_when, next, sent) => {
    const { createCalDAVClient } = await import('../../src/caldav/client.js');
    const client = await createCalDAVClient(config);
    accepted = 'none';
    commandGives(next);
    dav.requests.length = 0;
    await expect(client.fetchCalendars()).rejects.toThrow('HTTP 401');
    expect(dav.requests.map((r) => r.headers.authorization)).toEqual(sent);
  });

  it.each([
    ['a read', 'get_events_in_range', november, 'REPORT'],
    ['a write', 'create_event', newEvent, 'PUT'],
  ])('gives the reason of the command when it has no other, for %s', async (_what, name, args, method) => {
    const call = await connected();
    await call('get_events_in_range', november);
    dav.handler = (req) => {
      if (req.method === method) {
        accepted = 'none';
        commandGives('');
      }
      return answer(req);
    };
    const { isError, text } = await call(name, args);
    expect(isError).toBe(true);
    expect(text).toContain(EXPIRED);
    expect(text).not.toContain('may or may not');
    expect(dav.requests.filter((r) => r.method === method && isRefused(r)).length).toBeGreaterThan(0);
  });

  it('is replaced at startup too', async () => {
    dav.handler = (req) => {
      if (accepted === 'first') endSession();
      return answer(req);
    };
    const { createCalDAVClient } = await import('../../src/caldav/client.js');
    const client = await createCalDAVClient(config);
    expect(await client.fetchCalendars()).toHaveLength(1);
    expect(commandRuns()).toBe(2);
  });

  it('gives the reason of the command at startup, whatever tsdav tries next', async () => {
    dav.handler = (req) => {
      accepted = 'none';
      commandGives('');
      return req.url === '/' ? { status: 404 } : answer(req);
    };
    config = { ...config, DAV_URL: `${dav.url}dav/` } as Config;
    const { createCalDAVClient } = await import('../../src/caldav/client.js');
    await expect(createCalDAVClient(config)).rejects.toThrow(EXPIRED);
  });
});
