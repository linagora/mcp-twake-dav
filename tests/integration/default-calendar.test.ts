/**
 * The calendars a query reads when the model names none, or says "all": the user's main
 * calendar, as the server names it (RFC 6638 schedule-default-calendar-URL), rather than
 * every calendar the account sees, colleagues' included. With DAV_CALENDARS=mine, the
 * tools that read see only the user's own calendars, whatever the model asks.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import pino from 'pino';
import { createDualClients } from '../../src/caldav/client.js';
import { CalendarService } from '../../src/caldav/calendar-service.js';
import { AddressBookService } from '../../src/caldav/addressbook-service.js';
import { createServer } from '../../src/server.js';
import type { Config } from '../../src/config/schema.js';
import { calendarObjects, startFakeDav, type DavRequest, type FakeDav, type FakeDavOptions } from '../helpers/fake-dav.js';

const logger = pino({ level: 'silent' });

const event = (uid: string, summary: string) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20261113T110000Z\r\nDURATION:PT1H\r\nSUMMARY:${summary}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

// The user's main calendar, another of their own, a colleague's shared with write access, and a team's shared read-only
const CALENDARS = ['Agenda', 'Holidays', 'Colleague', 'Team'];
const DAY = '2026-11-13 to 2026-11-14';
const QUERY_TOOLS = ['get_events_in_range', 'get_next_event', 'get_todays_schedule', 'search_events', 'check_availability'];
/** A call of each query tool, without a calendar */
const QUERY_CALLS: Array<[string, Record<string, unknown>]> = [
  ['get_events_in_range', { when: DAY }],
  ['get_next_event', {}],
  ['get_todays_schedule', {}],
  ['search_events', { query: 'Event' }],
  ['check_availability', { start: '2026-11-13T09:00:00Z', end: '2026-11-13T18:00:00Z' }],
];

/** The calendar a request goes to */
const calendarOf = (url: string) => CALENDARS.find((c) => url.includes(`/${c}/`));

/**
 * A server with those calendars, and a client of the MCP server over it, with no default configured unless `configured`,
 * and every calendar readable unless `calendars` is "mine" (DAV_CALENDARS)
 */
function server(options: FakeDavOptions, configured?: string, calendars?: Config['DAV_CALENDARS']) {
  const s = { dav: undefined as unknown as FakeDav, client: undefined as unknown as Client };

  beforeAll(async () => {
    s.dav = await startFakeDav(CALENDARS, { sharedWithWrite: ['Colleague'], shareAccess: { Team: 'read' }, ...options });
    // an e-mail address, which list_invitations matches the attendees against
    const config = { DAV_URL: s.dav.url, DAV_AUTH_METHOD: 'basic', DAV_USERNAME: 'u', DAV_PASSWORD: 'p', DAV_ORGANIZER_EMAIL: 'u@example.com', DAV_DEFAULT_CALENDAR: configured, DAV_CALENDARS: calendars } as Config;
    const clients = await createDualClients(config, logger);
    // as index.ts does: the configured default as it is, "all" included
    const mcp = createServer(new CalendarService(clients.caldav, logger, config), new AddressBookService(clients.carddav, logger), logger, configured);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverTransport);
    s.client = new Client({ name: 'test', version: '1' }, { capabilities: {} });
    await s.client.connect(clientTransport);
  });

  afterAll(async () => {
    await s.client.close();
    await s.dav.close();
  });

  beforeEach(() => {
    s.dav.requests.length = 0;
    s.dav.handler = (req) => {
      if (req.method !== 'REPORT') return null;
      const calendar = CALENDARS.find((c) => req.url.includes(`/${c}/`));
      if (!calendar) return { status: 404 };
      return calendarObjects([{ href: `/calendars/u1/${calendar}/${calendar}.ics`, ical: event(calendar, `Event of ${calendar}`) }]);
    };
  });

  return {
    async call(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) {
      const result = await s.client.callTool({ name, arguments: args }, undefined, { signal });
      return (result.content as Array<{ text: string }>).map((c) => c.text).join('\n');
    },
    /** Leave the first request `match` picks without an answer: resolves, once it arrives, to the end of its connection */
    hang(match: (req: DavRequest) => boolean): Promise<Promise<void>> {
      const reports = s.dav.handler;
      let held = false;
      return new Promise((arrived) => {
        s.dav.handler = (req, res) => {
          if (held || !match(req)) return reports(req, res);
          held = true;
          arrived(new Promise<void>((ended) => res.on('close', () => ended())));
          return undefined;
        };
      });
    },
    /** What the model reads about a tool */
    async description(tool: string) {
      const { tools } = await s.client.listTools();
      return tools.find((t) => t.name === tool)?.description ?? '';
    },
    /** What the model reads about the `calendar` parameter of a tool */
    async calendarParam(tool: string) {
      const { tools } = await s.client.listTools();
      const schema = tools.find((t) => t.name === tool)?.inputSchema as { properties?: Record<string, { description?: string }> };
      return schema?.properties?.calendar?.description ?? '';
    },
    reported: () => s.dav.requests.filter((r) => r.method === 'REPORT').map((r) => r.url),
    clear: () => { s.dav.requests.length = 0; },
    /** Answer `status` to the first `times` requests `match` picks, after the REPORT handler is set */
    fail(match: (req: DavRequest) => boolean, status: number, times = Infinity) {
      const reports = s.dav.handler;
      let left = times;
      s.dav.handler = (req, res) => (match(req) && left-- > 0 ? { status } : reports(req, res));
    },
  };
}

/** What a query without a calendar, then with "all", reads: the calendars it reported on */
async function readsWithoutACalendar(dav: ReturnType<typeof server>) {
  const seen: string[][] = [];
  for (const args of [{}, { calendar: 'all' }]) {
    dav.clear();
    const text = await dav.call('get_events_in_range', { when: DAY, ...args });
    seen.push(CALENDARS.filter((c) => text.includes(`Event of ${c}`)));
    expect(dav.reported().length).toBeGreaterThan(0);
    expect(dav.reported().every((url) => seen.at(-1)!.some((c) => url.includes(`/${c}/`)))).toBe(true);
  }
  return seen;
}

describe('a server that names the main calendar on the principal', () => {
  const dav = server({ defaultCalendar: 'Agenda' });

  it('reads only that calendar when the model names none, or says "all"', async () => {
    expect(await readsWithoutACalendar(dav)).toEqual([['Agenda'], ['Agenda']]);
  });

  it('tells the model so, and how to reach every calendar', async () => {
    for (const tool of QUERY_TOOLS) {
      const text = await dav.calendarParam(tool);
      expect(text, tool).toContain('Defaults to your main calendar');
      expect(text, tool).not.toContain('Defaults to all calendars');
      expect(text, tool).not.toContain('"all" for every calendar');
      expect(text, tool).toContain('For every calendar, ask "writable" and "read-only"');
    }
  });

  it('never tells the model elsewhere that "all" reads every calendar', async () => {
    // a sentence that pairs "all" with every calendar sends the model to "all" for what it no longer reads
    const allIsEvery = /"all"[^.]*every calendar/;
    for (const tool of QUERY_TOOLS) expect(await dav.description(tool), tool).not.toMatch(allIsEvery);
    const listing = await dav.call('list_calendars');
    expect(listing).not.toMatch(allIsEvery);
    expect(listing).toContain('For every calendar, ask "writable" and "read-only"');
  });

  it('makes the five query tools read only that calendar', async () => {
    for (const [tool, args] of QUERY_CALLS) {
      dav.clear();
      await dav.call(tool, args);
      expect(dav.reported().length, tool).toBeGreaterThan(0);
      expect(new Set(dav.reported().map(calendarOf)), tool).toEqual(new Set(['Agenda']));
    }
  });

  it('reads every calendar through "writable" and "read-only", as the model is told', async () => {
    const read = new Set<string>();
    for (const calendar of ['writable', 'read-only']) {
      const text = await dav.call('get_events_in_range', { when: DAY, calendar });
      for (const c of CALENDARS) if (text.includes(`Event of ${c}`)) read.add(c);
    }
    expect(read).toEqual(new Set(CALENDARS));
  });

  it('leaves list_invitations and the tools that find an event by UID searching every calendar', async () => {
    dav.clear();
    await dav.call('list_invitations');
    expect(new Set(dav.reported().map(calendarOf))).toEqual(new Set(CALENDARS));
    dav.clear();
    expect(await dav.call('update_event', { uid: 'nowhere', calendar: 'all', title: 'Moved' })).toMatch(/not found/i);
    expect(new Set(dav.reported().map(calendarOf))).toEqual(new Set(CALENDARS));
  });

  it('still reaches the other calendars by group or by name', async () => {
    const mine = await dav.call('get_events_in_range', { when: DAY, calendar: 'mine' });
    expect(CALENDARS.filter((c) => mine.includes(`Event of ${c}`))).toEqual(['Agenda', 'Holidays']);
    const colleague = await dav.call('get_events_in_range', { when: DAY, calendar: 'Colleague' });
    expect(CALENDARS.filter((c) => colleague.includes(`Event of ${c}`))).toEqual(['Colleague']);
  });
});

describe('a server that names the main calendar, with DAV_DEFAULT_CALENDAR set', () => {
  const dav = server({ defaultCalendar: 'Agenda' }, 'Holidays');

  it('reads the configured calendar', async () => {
    expect(await readsWithoutACalendar(dav)).toEqual([['Holidays'], ['Holidays']]);
  });
});

describe('a server that names the main calendar, with a group as DAV_DEFAULT_CALENDAR', () => {
  const dav = server({ defaultCalendar: 'Agenda' }, 'mine');

  it('reads the calendars of the group', async () => {
    expect(await readsWithoutACalendar(dav)).toEqual([['Agenda', 'Holidays'], ['Agenda', 'Holidays']]);
  });
});

describe('a server that names the main calendar, with DAV_DEFAULT_CALENDAR=all', () => {
  const dav = server({ defaultCalendar: 'Agenda' }, 'all');

  it('reads every calendar, as before', async () => {
    const every = [...CALENDARS];
    expect(await readsWithoutACalendar(dav)).toEqual([every, every]);
  });

  it('tells the model so', async () => {
    for (const tool of QUERY_TOOLS) {
      const text = await dav.calendarParam(tool);
      expect(text, tool).toContain('Defaults to every calendar');
      expect(text, tool).not.toContain('main calendar');
    }
  });
});

describe('a server that names no calendar', () => {
  const dav = server({});

  it('reads every calendar, as before', async () => {
    const every = [...CALENDARS];
    expect(await readsWithoutACalendar(dav)).toEqual([every, every]);
  });

  it('lists the calendars without claiming that a main one is read', async () => {
    const listing = await dav.call('list_calendars');
    expect(listing).not.toContain('main calendar');
    expect(listing).toContain('the default calendar that its calendar parameter describes');
  });
});

describe('a server that names the main calendar, without publishing access rights', () => {
  const dav = server({ defaultCalendar: 'Agenda', withoutAccessRights: true });

  it('refuses the groups, and the model is told to name the calendars one by one', async () => {
    expect(await dav.call('get_events_in_range', { when: DAY, calendar: 'writable' })).toContain('does not publish the access rights');
    for (const tool of QUERY_TOOLS) expect(await dav.calendarParam(tool), tool).toContain('name the calendars one by one');
  });
});

describe('a server that names it on the scheduling inbox, as RFC 6638 writes it', () => {
  const dav = server({ defaultCalendar: 'Agenda', defaultCalendarOn: 'inbox' });

  it('reads only that calendar when the model names none, or says "all"', async () => {
    expect(await readsWithoutACalendar(dav)).toEqual([['Agenda'], ['Agenda']]);
  });
});

/** The question the server answers with the main calendar */
const asksMainCalendar = (req: DavRequest) => req.method === 'PROPFIND' && req.body.includes('schedule-default-calendar-URL');

describe('a server too busy to answer once, as a 503 says', () => {
  const dav = server({ defaultCalendar: 'Agenda' });
  beforeEach(() => dav.fail(asksMainCalendar, 503, 1));

  it('is asked again, and the query reads only the main calendar', async () => {
    expect(await readsWithoutACalendar(dav)).toEqual([['Agenda'], ['Agenda']]);
  });
});

describe('a server that fails once to say which calendar is the main one, then answers', () => {
  const dav = server({ defaultCalendar: 'Agenda' });
  beforeEach(() => dav.fail(asksMainCalendar, 500, 1));

  it('reads every calendar that once, and only the main calendar at the next query', async () => {
    const every = [...CALENDARS];
    expect(await readsWithoutACalendar(dav)).toEqual([every, ['Agenda']]);
  });
});

describe('a server that names it on the scheduling inbox, and fails once to give the inbox', () => {
  const dav = server({ defaultCalendar: 'Agenda', defaultCalendarOn: 'inbox' });
  beforeEach(() => dav.fail((req) => req.method === 'PROPFIND' && req.body.includes('schedule-inbox-URL'), 500, 1));

  it('reads every calendar that once, and only the main calendar at the next query', async () => {
    const every = [...CALENDARS];
    expect(await readsWithoutACalendar(dav)).toEqual([every, ['Agenda']]);
  });
});

describe('a query cancelled while the server is asked for the main calendar', () => {
  const dav = server({ defaultCalendar: 'Agenda' });

  it('leaves the next queries reading only the main calendar', async () => {
    const asked = dav.hang(asksMainCalendar);
    const cancel = new AbortController();
    const first = dav.call('get_events_in_range', { when: DAY }, cancel.signal).catch(() => 'cancelled');
    const ended = await asked;
    cancel.abort();
    expect(await first).toBe('cancelled');
    // the request is gone on the server's side too, so the search behind it has failed by now
    await ended;
    await new Promise((resolve) => setImmediate(resolve));
    expect(await readsWithoutACalendar(dav)).toEqual([['Agenda'], ['Agenda']]);
  });
});

describe('a server that fails to say which calendar is the main one', () => {
  const dav = server({ defaultCalendar: 'Agenda' });
  beforeEach(() => dav.fail(asksMainCalendar, 500));

  it('reads every calendar, as before, rather than failing', async () => {
    const every = [...CALENDARS];
    expect(await readsWithoutACalendar(dav)).toEqual([every, every]);
  });
});

/** The groups of calendars, which a server that reads only your calendars no longer offers */
const GROUPS = /writable|shared-write|read-only/i;

/** Why a server that reads only your calendars refuses one, or a group */
const notYours = (calendar: string) =>
  `"${calendar}" is not among the calendars list_calendars gives as yours, and this server reads only those (DAV_CALENDARS=mine)`;
const GROUP_NOT_YOURS = 'This group takes in calendars that list_calendars does not give as yours, and this server reads only those (DAV_CALENDARS=mine)';

describe('DAV_CALENDARS=mine', () => {
  const dav = server({ defaultCalendar: 'Agenda' }, undefined, 'mine');

  it('lists only your calendars, and no group', async () => {
    const listing = await dav.call('list_calendars');
    expect(CALENDARS.filter((c) => listing.includes(c))).toEqual(['Agenda', 'Holidays']);
    expect(listing).not.toMatch(GROUPS);
    expect(listing).toContain('the default calendar that its calendar parameter describes');
  });

  it('refuses a calendar shared with you in every query tool, saying why, without reading it', async () => {
    for (const [tool, args] of QUERY_CALLS) {
      for (const calendar of ['Colleague', 'Team']) {
        dav.clear();
        expect(await dav.call(tool, { ...args, calendar }), `${tool} ${calendar}`).toContain(notYours(calendar));
        expect(dav.reported(), `${tool} ${calendar}`).toEqual([]);
      }
    }
  });

  it('still reads one of your calendars by its name', async () => {
    const text = await dav.call('get_events_in_range', { when: DAY, calendar: 'Holidays' });
    expect(CALENDARS.filter((c) => text.includes(`Event of ${c}`))).toEqual(['Holidays']);
  });

  it('refuses the groups that take in calendars shared with you, saying why, without reading them', async () => {
    for (const calendar of ['writable', 'shared-write', 'read-only', 'readonly']) {
      dav.clear();
      const text = await dav.call('get_events_in_range', { when: DAY, calendar });
      expect(text, calendar).toContain(GROUP_NOT_YOURS);
      expect(dav.reported(), calendar).toEqual([]);
    }
    const mine = await dav.call('get_events_in_range', { when: DAY, calendar: 'mine' });
    expect(CALENDARS.filter((c) => mine.includes(`Event of ${c}`))).toEqual(['Agenda', 'Holidays']);
  });

  it('tells the model of your calendars only, with no group', async () => {
    for (const tool of QUERY_TOOLS) {
      const param = await dav.calendarParam(tool);
      expect(param, tool).toContain('One of your calendars, by name.');
      expect(param, tool).toContain('Defaults to your main calendar, as the server names it; to all your calendars when it names none.');
      expect(param, tool).not.toMatch(/group|"mine"|writable|read-only/i);
      expect(await dav.description(tool), tool).not.toMatch(/group/i);
    }
    expect(await dav.description('list_calendars')).toBe('List your calendars.');
  });

  it('looks for invitations in your calendars only, and refuses the others, saying why', async () => {
    for (const args of [{}, { calendar: 'all' }]) {
      dav.clear();
      await dav.call('list_invitations', args);
      expect(new Set(dav.reported().map(calendarOf))).toEqual(new Set(['Agenda', 'Holidays']));
    }
    expect(await dav.calendarParam('list_invitations')).toContain('otherwise all your calendars');
    dav.clear();
    expect(await dav.call('list_invitations', { calendar: 'Colleague' })).toContain(notYours('Colleague'));
    expect(await dav.call('list_invitations', { calendar: 'writable' })).toContain(GROUP_NOT_YOURS);
    expect(dav.reported()).toEqual([]);
  });

  it('leaves the tools that write as they were: they still reach the calendars shared with you', async () => {
    dav.clear();
    expect(await dav.call('update_event', { uid: 'nowhere', calendar: 'all', title: 'Moved' })).toMatch(/not found/i);
    expect(new Set(dav.reported().map(calendarOf))).toEqual(new Set(CALENDARS));
    // the calendar is accepted: what stops this client is that it cannot be asked for approval
    const created = await dav.call('create_event', { title: 'Review', start: '2026-11-13T09:00:00Z', end: '2026-11-13T10:00:00Z', calendar: 'Colleague' });
    expect(created).toContain('cannot ask the user for approval');
  });
});

describe('DAV_CALENDARS=mine, on a server that does not publish access rights', () => {
  const dav = server({ defaultCalendar: 'Agenda', withoutAccessRights: true }, undefined, 'mine');

  it('reads nothing, saying why, rather than calendars that may not be yours', async () => {
    const why = 'This server does not publish the access rights of its calendars, so yours cannot be told from the others (DAV_CALENDARS=mine)';
    expect(await dav.call('list_calendars')).toContain(why);
    for (const args of [{}, { calendar: 'Agenda' }, { calendar: 'mine' }]) {
      dav.clear();
      expect(await dav.call('get_events_in_range', { when: DAY, ...args })).toContain(why);
      expect(dav.reported()).toEqual([]);
    }
    for (const args of [{}, { calendar: 'mine' }]) expect(await dav.call('list_invitations', args)).toContain(why);
    expect(dav.reported()).toEqual([]);
  });
});

describe('DAV_CALENDARS=mine, on a server that fails once to give the access rights', () => {
  const dav = server({ defaultCalendar: 'Agenda' }, undefined, 'mine');

  it('says they could not be read just now, and asks for them again at the next query', async () => {
    dav.fail((req) => req.method === 'PROPFIND' && req.body.includes('share-access'), 500, 1);
    expect(await dav.call('get_events_in_range', { when: DAY, calendar: 'Agenda' })).toContain(
      'The access rights of the calendars could not be read just now, so yours cannot be told from the others (DAV_CALENDARS=mine)'
    );
    const text = await dav.call('get_events_in_range', { when: DAY, calendar: 'Agenda' });
    expect(CALENDARS.filter((c) => text.includes(`Event of ${c}`))).toEqual(['Agenda']);
  });
});

describe('DAV_CALENDARS=mine, with a calendar you own but may only read', () => {
  const dav = server({ defaultCalendar: 'Agenda', readOnly: ['Holidays'] }, undefined, 'mine');

  it('leaves it out, as list_calendars does not give it as yours: some servers cannot tell it from one shared read-only', async () => {
    const listing = await dav.call('list_calendars');
    expect(CALENDARS.filter((c) => listing.includes(c))).toEqual(['Agenda']);
    expect(await dav.call('get_events_in_range', { when: DAY, calendar: 'Holidays' })).toContain(notYours('Holidays'));
  });
});

describe('DAV_CALENDARS=mine, on an account where no calendar is shared read-only', () => {
  const dav = server({ defaultCalendar: 'Agenda', shareAccess: {} }, undefined, 'mine');

  it('refuses the group "read-only" all the same, in every tool that reads', async () => {
    expect(await dav.call('get_events_in_range', { when: DAY, calendar: 'read-only' })).toContain(GROUP_NOT_YOURS);
    expect(await dav.call('list_invitations', { calendar: 'read-only' })).toContain(GROUP_NOT_YOURS);
  });
});

describe('DAV_CALENDARS=mine, with DAV_DEFAULT_CALENDAR=mine', () => {
  const dav = server({ defaultCalendar: 'Agenda' }, 'mine', 'mine');

  it('reads all your calendars, and tells the model so without naming a group', async () => {
    const yours = ['Agenda', 'Holidays'];
    expect(await readsWithoutACalendar(dav)).toEqual([yours, yours]);
    for (const tool of QUERY_TOOLS) {
      const param = await dav.calendarParam(tool);
      expect(param, tool).toContain('Defaults to all your calendars.');
      expect(param, tool).not.toMatch(/group|"mine"/i);
    }
  });
});

describe('DAV_CALENDARS=mine, with a calendar shared with you as DAV_DEFAULT_CALENDAR', () => {
  const dav = server({ defaultCalendar: 'Agenda' }, 'Colleague', 'mine');

  it('refuses it, saying why, without reading it', async () => {
    const text = await dav.call('get_events_in_range', { when: DAY });
    expect(text).toContain(notYours('Colleague'));
    expect(dav.reported()).toEqual([]);
  });
});

describe('DAV_CALENDARS=mine, where a query without a calendar would read every calendar', () => {
  const yours = ['Agenda', 'Holidays'];

  describe('set by DAV_DEFAULT_CALENDAR=all', () => {
    const dav = server({ defaultCalendar: 'Agenda' }, 'all', 'mine');

    it('reads all your calendars, and only them', async () => {
      expect(await readsWithoutACalendar(dav)).toEqual([yours, yours]);
    });

    it('tells the model so', async () => {
      for (const tool of QUERY_TOOLS) expect(await dav.calendarParam(tool), tool).toContain('Defaults to all your calendars.');
    });
  });

  describe('on a server that names no main calendar', () => {
    const dav = server({}, undefined, 'mine');

    it('reads all your calendars, and only them', async () => {
      expect(await readsWithoutACalendar(dav)).toEqual([yours, yours]);
    });
  });

  describe('on a server that names a calendar shared with you as the main one', () => {
    const dav = server({ defaultCalendar: 'Colleague' }, undefined, 'mine');

    it('reads all your calendars, and only them', async () => {
      expect(await readsWithoutACalendar(dav)).toEqual([yours, yours]);
    });
  });
});
