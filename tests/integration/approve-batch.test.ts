/**
 * approve_batch: the user approves a list of writes once; each matching call with the batchId then runs
 * without another question, and anything else asks as usual.
 */
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Logger } from 'pino';
import { createServer } from '../../src/server.js';
import type { CalendarService } from '../../src/caldav/calendar-service.js';
import type { AddressBookService } from '../../src/caldav/addressbook-service.js';
import { buildICalString } from '../../src/transformers/event-builder.js';
import { buildVCardString } from '../../src/transformers/contact-builder.js';

const logger = { info() {}, debug() {}, warn() {}, error() {}, fatal() {}, trace() {}, child() { return logger; } } as unknown as Logger;

const start = new Date('2026-11-05T13:00:00Z');
const end = new Date('2026-11-05T14:00:00Z');
const eventRaw = buildICalString({ title: 'Point budget', start, end, timezone: 'Europe/Paris', organizer: { email: 'alice.martin@example.com', name: 'Alice MARTIN' }, attendees: [{ email: 'bob.durand@example.com', name: 'Bob DURAND' }] });
const event = {
  uid: 'ev-1', summary: 'Point budget', description: undefined, startDate: start, endDate: end, location: 'Salle 2', attendees: ['Bob DURAND'], attendeeDetails: [],
  timezone: 'Europe/Paris', status: undefined, isRecurring: false, allDay: false, recurrenceRule: undefined, url: 'https://dav.example.com/cal/ev-1.ics', etag: '"1"', _raw: eventRaw,
};
const contact = {
  uid: 'c-1', name: { formatted: 'Bob DURAND' }, emails: ['bob.durand@example.com'], phones: ['+33 1 23 45 67 89'], organization: 'Example', version: '4.0',
  url: 'https://dav.example.com/ab/c-1.vcf', etag: '"2"', _raw: buildVCardString({ name: 'Bob DURAND', email: 'bob.durand@example.com', phone: '+33 1 23 45 67 89', organization: 'Example' }),
};

function setup(opts: { answers?: ('accept' | 'decline')[]; elicitation?: boolean; approval?: 'elicit' | 'client'; client?: string } = {}) {
  const writes: string[] = [];
  const prompts: string[] = [];
  const fields: [title: string, line?: string][][] = [];
  const calendarService = {
    listCalendars: async () => [],
    findEventByUid: async () => event,
    resolveCalendarName: (name?: string) => (name === 'all' ? undefined : name),
    resolveCreateTarget: async () => ({ displayName: 'Perso', url: 'https://dav.example.com/cal/' }),
    createEvent: async () => (writes.push('createEvent'), { url: 'https://dav.example.com/cal/new.ics', etag: '"n"' }),
    updateEvent: async () => (writes.push('updateEvent'), { url: event.url, etag: '"3"' }),
    deleteEvent: async () => void writes.push('deleteEvent'),
    listPendingInvitations: async () => [{ uid: 'inv-1', summary: 'Comité', organizer: { name: 'Bob DURAND', email: 'bob.durand@example.com' }, proposedStart: start, proposedEnd: end, userPartstat: 'NEEDS-ACTION', url: 'x', etag: 'y' }],
    findInvitation: async (uid: string) => (await calendarService.listPendingInvitations()).find((i) => i.uid === uid) ?? null,
    respondToInvitation: async () => void writes.push('respondToInvitation'),
  } as unknown as CalendarService;
  const addressBookService = {
    listAddressBooks: async () => [],
    findContactByUid: async () => contact,
    createContact: async () => (writes.push('createContact'), { url: 'u', etag: 'e' }),
    updateContact: async () => (writes.push('updateContact'), { url: 'u', etag: 'e' }),
    deleteContact: async () => void writes.push('deleteContact'),
  } as unknown as AddressBookService;
  const server = createServer(calendarService, addressBookService, logger, undefined, undefined, 'Europe/Paris', {
    DAV_USERNAME: 'alice.martin@example.com',
    DAV_ORGANIZER_EMAIL: 'alice.martin@example.com',
    DAV_ORGANIZER_NAME: 'Alice MARTIN',
    DAV_APPROVAL: opts.approval ?? 'elicit',
    DAV_APPROVAL_TIMEOUT_MS: 2000,
    USER_LANGUAGE: 'fr',
  });
  const client = new Client({ name: opts.client ?? 't', version: '0' }, { capabilities: opts.elicitation === false ? {} : { elicitation: { form: {} } } });
  if (opts.elicitation !== false) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      const { properties } = (req.params as { requestedSchema: { properties: Record<string, { title: string; description?: string }> } }).requestedSchema;
      prompts.push(req.params.message);
      fields.push(Object.values(properties).map(({ title, description }) => [title, description?.replaceAll('\u00a0', ' ')]));
      const action = opts.answers?.shift() ?? 'decline';
      return action === 'accept' ? { action, content: Object.fromEntries(Object.keys(properties).map((name) => [name, true])) } : { action };
    });
  }
  const ready = (async () => {
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    await client.connect(ct);
  })();
  const call = async (name: string, args: Record<string, unknown>) => {
    await ready;
    const r = await client.callTool({ name, arguments: args });
    return { isError: Boolean(r.isError), text: (r.content as { text: string }[]).map((c) => c.text).join('\n') };
  };
  const batchOf = async (actions: { tool: string; arguments: Record<string, unknown> }[]) => {
    const r = await call('approve_batch', { actions });
    return { ...r, batchId: /"batchId":"([0-9a-f]{32})"/.exec(r.text)?.[1] };
  };
  return { call, batchOf, writes, prompts, fields, client };
}

const WRITES: [string, Record<string, unknown>, string][] = [
  ['create_event', { title: 'Point budget', start: '2026-11-05T14:00:00+01:00', end: '2026-11-05T15:00:00+01:00', attendees: [{ email: 'bob.durand@example.com', name: 'Bob DURAND' }] }, 'createEvent'],
  ['update_event', { uid: 'ev-1', title: 'Point budget Q1' }, 'updateEvent'],
  ['delete_event', { uid: 'ev-1' }, 'deleteEvent'],
  ['add_alarm', { uid: 'ev-1', trigger: '15 minutes' }, 'updateEvent'],
  ['remove_alarm', { uid: 'ev-1', alarmIndex: 'all' }, 'updateEvent'],
  ['respond_to_invitation', { uid: 'inv-1', response: 'accept' }, 'respondToInvitation'],
  ['create_contact', { name: 'Chloé PETIT', email: 'chloe.petit@example.com' }, 'createContact'],
  ['update_contact', { uid: 'c-1', phone: '+33 6 00 00 00 00' }, 'updateContact'],
  ['delete_contact', { uid: 'c-1' }, 'deleteContact'],
];

const second = { ...WRITES[0][1], title: 'Point budget 2' };

describe('approve_batch', () => {
  it('creates two events after one approval of the batch', async () => {
    const t = setup({ answers: ['accept'] });
    const b = await t.batchOf([
      { tool: 'create_event', arguments: WRITES[0][1] },
      { tool: 'create_event', arguments: second },
    ]);
    expect(b.batchId, b.text).toBeDefined();
    // what they share is said once, and there is no reference, nor "do it now", for each
    expect(t.prompts).toEqual([
      [
        "Approuver ces 2 actions en une fois ? Chacune ne s'exécute que telle quelle, une fois, dans les 15 minutes.",
        '',
        'Twake Calendar : Créer un événement',
        'En tant que : Alice MARTIN (votre compte)',
        'Agenda : Perso',
        'Quand : 2026-11-05 14:00 → 15:00 (Europe/Paris)',
        'Invités : Bob DURAND <bob.durand@example.com> (ils reçoivent une invitation envoyée en votre nom)',
        '',
        '[1/2] Titre : Point budget',
        '[2/2] Titre : Point budget 2',
      ].join('\n'),
    ]);
    expect(t.writes).toEqual([]);
    expect((await t.call('create_event', { ...WRITES[0][1], batchId: b.batchId })).isError).toBe(false);
    expect((await t.call('create_event', { ...second, batchId: b.batchId })).isError).toBe(false);
    expect(t.prompts).toHaveLength(1);
    expect(t.writes).toEqual(['createEvent', 'createEvent']);
  });

  it('asks again for a create_event whose arguments are not in the batch', async () => {
    const t = setup({ answers: ['accept', 'accept'] });
    const b = await t.batchOf([{ tool: 'create_event', arguments: WRITES[0][1] }]);
    const r = await t.call('create_event', { ...WRITES[0][1], title: 'Autre chose', batchId: b.batchId });
    expect(t.prompts).toHaveLength(2);
    expect(t.prompts[1]).toContain('Titre : Autre chose');
    expect(r.text).toContain('batch not used');
    expect(t.writes).toEqual(['createEvent']);
  });

  it('shows Claude Code each action under the name of its event or contact, on lines it shows whole', async () => {
    const t = setup({ answers: ['accept', 'accept'], client: 'claude-code' });
    const day = (title: string, date: string) => ({ tool: 'create_event', arguments: { title, start: `${date}T14:00:00+01:00`, end: `${date}T15:00:00+01:00` } });
    await t.batchOf([day('Point budget', '2026-11-05'), day('Comité de suivi du projet Atlas', '2026-11-06')]);
    await t.batchOf([WRITES[5], WRITES[2], WRITES[7], WRITES[6]].map(([tool, args]) => ({ tool, arguments: args })));
    const shared = ['En tant que : Alice MARTIN (votre compte)', "Chacune ne s'exécute que telle quelle, une fois, dans les 15 minutes."];
    expect(t.prompts.map((prompt) => prompt.replaceAll('\u00a0', ' ').split('\n'))).toEqual([
      ['Twake Calendar : Créer un événement (2 fois)', shared[0], 'Agenda : Perso', shared[1]],
      ['Approuver ces 4 actions en une fois ?', ...shared],
    ]);
    expect(t.fields).toEqual([
      [
        ['1. Point budget', 'Quand : 2026-11-05 14:00 → 15:00 (Europe/Paris)'],
        ['2. Comité de suivi du pr...', 'Titre : Comité de suivi du projet Atlas'],
        ['2. 2/2', '│ Quand : 2026-11-06 14:00 → 15:00 (Europe/Paris)'],
      ],
      [
        ['1. Comité', 'Répondre à une invitation │ 2026-11-05 14:00 → 15:00 (Europe/Paris)'],
        ['1. 2/3', '│ Organisateur : Bob DURAND <bob.durand@example.com>'],
        ['1. 3/3', "│ Réponse : accepter (l'organisateur reçoit votre réponse)"],
        ['2. Point budget', 'Supprimer un événement (définitif) │ 2026-11-05 14:00 → 15:00'],
        ['2. 2/3', '(Europe/Paris) │ Prévenus : Bob DURAND (le serveur peut leur envoyer une'],
        ['2. 3/3', 'annulation)'],
        ['3. Bob DURAND', 'Modifier un contact │ bob.durand@example.com'],
        ['3. 2/2', '│ Changements : phone: +33 1 23 45 67 89 → +33 6 00 00 00 00'],
        ['4. Chloé PETIT', 'Créer un contact │ E-mail : chloe.petit@example.com'],
      ],
    ]);
  });

  it('writes nothing while preparing the batch', async () => {
    const t = setup({ answers: ['decline'] });
    const b = await t.batchOf(WRITES.map(([tool, args]) => ({ tool, arguments: args })));
    expect(b.batchId).toBeUndefined();
    expect(b.text).toContain('Batch not approved');
    expect(t.prompts).toHaveLength(1);
    expect(t.prompts[0]).toContain(`${WRITES.length} actions`);
    expect(t.writes).toEqual([]);
  });

  it('refuses a batch with a read tool', async () => {
    const t = setup({ answers: ['accept'] });
    const b = await t.batchOf([
      { tool: 'create_event', arguments: WRITES[0][1] },
      { tool: 'get_events_in_range', arguments: { start: '2026-11-05', end: '2026-11-06' } },
    ]);
    expect(b.isError).toBe(true);
    expect(b.text).toContain('action 2 (get_events_in_range) does not write');
    expect(t.prompts).toEqual([]);
  });

  it.each(WRITES)('%s runs once approved in a batch, without another question', async (tool, args, write) => {
    const t = setup({ answers: ['accept'] });
    const b = await t.batchOf([{ tool, arguments: args }]);
    expect(b.batchId, b.text).toBeDefined();
    expect(t.writes).toEqual([]);
    const r = await t.call(tool, { ...args, batchId: b.batchId });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).not.toContain('batch not used');
    expect(t.prompts).toHaveLength(1);
    expect(t.writes).toEqual([write]);
  });

  it('creates no batch with DAV_APPROVAL=client, and tells the agent of it only when there is one', async () => {
    const t = setup({ approval: 'client' });
    const b = await t.batchOf([{ tool: 'create_event', arguments: WRITES[0][1] }]);
    expect(b.batchId).toBeUndefined();
    expect(b.text).toContain('client');
    expect(t.client.getInstructions()).toBeUndefined();
    const asks = setup();
    await asks.call('list_calendars', {});
    expect(asks.client.getInstructions()).toContain('approve_batch');
  });
});
