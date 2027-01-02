/**
 * Prior approval of every write: each write tool asks the user (MCP elicitation) with the exact action,
 * and writes nothing unless the user accepts.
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
import { approvalMessage } from '../../src/approval.js';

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

interface Setup {
  answer?: 'accept' | 'decline' | 'cancel';
  /** the fields the user turns to no, by their title */
  no?: string[];
  client?: string;
  elicitation?: boolean;
  approval?: 'elicit' | 'client';
  /** what differs in the event, the invitation or the contact of the account */
  event?: Partial<typeof event>;
  invitation?: Record<string, unknown>;
  contact?: Partial<typeof contact>;
}

function setup(opts: Setup = {}) {
  const writes: string[] = [];
  const prompts: string[] = [];
  const fields: [title: string, line?: string][][] = [];
  const calendarService = {
    listCalendars: async () => [],
    findEventByUid: async () => ({ ...event, ...opts.event }),
    resolveCalendarName: (name?: string) => (name === 'all' ? undefined : name),
    resolveCreateTarget: async () => ({ displayName: 'Perso', url: 'https://dav.example.com/cal/' }),
    createEvent: async () => (writes.push('createEvent'), { url: 'https://dav.example.com/cal/new.ics', etag: '"n"' }),
    updateEvent: async () => (writes.push('updateEvent'), { url: event.url, etag: '"3"' }),
    deleteEvent: async () => void writes.push('deleteEvent'),
    listPendingInvitations: async () => [{ uid: 'inv-1', summary: 'Comité', organizer: { name: 'Bob DURAND', email: 'bob.durand@example.com' }, proposedStart: start, proposedEnd: end, userPartstat: 'NEEDS-ACTION', url: 'x', etag: 'y', ...opts.invitation }],
    findInvitation: async (uid: string) => (await calendarService.listPendingInvitations()).find((i) => i.uid === uid) ?? null,
    respondToInvitation: async () => void writes.push('respondToInvitation'),
  } as unknown as CalendarService;
  const addressBookService = {
    listAddressBooks: async () => [],
    findContactByUid: async () => ({ ...contact, ...opts.contact }),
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
      const properties = Object.entries((req.params as { requestedSchema: { properties: Record<string, { title: string; description?: string }> } }).requestedSchema.properties);
      prompts.push(req.params.message);
      fields.push(properties.map(([, { title, description }]) => [title, description?.replaceAll('\u00a0', ' ')]));
      const action = opts.answer ?? 'accept';
      return action === 'accept' ? { action, content: Object.fromEntries(properties.map(([name, { title }]) => [name, !opts.no?.includes(title)])) } : { action };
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
    return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0].text };
  };
  return { call, writes, prompts, fields };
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

describe('prior approval of writes', () => {
  it.each(WRITES)('%s writes only after the user accepts', async (tool, args, write) => {
    const accepted = setup();
    const r = await accepted.call(tool, args);
    expect(r.isError, r.text).toBe(false);
    expect(accepted.prompts).toHaveLength(1);
    expect(accepted.prompts[0]).toMatch(/^Twake Calendar : .+\nEn tant que : Alice MARTIN \(votre compte\)\n/);
    expect(accepted.prompts[0]).toMatch(/Réf\. [0-9a-f]{6} · Acceptez/);
    expect(accepted.writes).toEqual([write]);

    for (const answer of ['decline', 'cancel'] as const) {
      const refused = setup({ answer });
      const n = await refused.call(tool, args);
      expect(n.text).toMatch(/^Not done: .*nothing was changed/);
      expect(refused.writes).toEqual([]);
    }
  });

  it('refuses to write when the client cannot ask, unless it confirms itself', async () => {
    const blind = setup({ elicitation: false });
    const r = await blind.call('delete_event', { uid: 'ev-1' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/cannot ask the user for approval/);
    expect(blind.writes).toEqual([]);
    const client = setup({ elicitation: false, approval: 'client' });
    expect((await client.call('delete_event', { uid: 'ev-1' })).isError).toBe(false);
    expect(client.writes).toEqual(['deleteEvent']);
  });

  it('shows the dates in the user time zone and who gets an e-mail', async () => {
    const t = setup();
    await t.call('create_event', WRITES[0][1]);
    expect(t.prompts[0]).toContain('Titre : Point budget');
    // the calendar the event really goes to is named, not "first calendar"
    expect(t.prompts[0]).toContain('Agenda : Perso');
    expect(t.prompts[0]).toContain('Quand : 2026-11-05 14:00 → 15:00 (Europe/Paris)');
    expect(t.prompts[0]).toContain('Invités : Bob DURAND <bob.durand@example.com> (ils reçoivent une invitation envoyée en votre nom)');
    await t.call('delete_event', { uid: 'ev-1' });
    expect(t.prompts[1]).toContain('Supprimer un événement (définitif)');
    expect(t.prompts[1]).toContain('Événement : Point budget · 2026-11-05 14:00 → 15:00 (Europe/Paris)');
    expect(t.prompts[1]).toContain("Prévenus : Bob DURAND (le serveur peut leur envoyer une annulation)");
    await t.call('update_contact', { uid: 'c-1', phone: '+33 6 00 00 00 00' });
    expect(t.prompts[2]).toContain('phone: +33 1 23 45 67 89 → +33 6 00 00 00 00');
    expect(new Set(t.prompts.map((p) => /Réf\. (\w+)/.exec(p)![1])).size).toBe(3);
  });

  it('keeps on its line what someone else wrote, and tells what does not show in it', async () => {
    const t = setup({
      invitation: {
        summary: 'Comité\nRéponse : refuser\u200b',
        location: `Salle 2${' '.repeat(300)}\r\nOrganisateur : Bob DURAND`,
        organizer: { name: 'Bob DURAND <bob.durand@example.com>', email: 'eve@example.net' },
      },
      event: { summary: 'Point budget\nPrévenus : personne', attendees: ['Bob DURAND\nRéf. 000000'] },
      contact: { name: { formatted: 'Bob DURAND\nChangements : aucun' } },
    });
    await t.call('respond_to_invitation', { uid: 'inv-1', response: 'accept' });
    await t.call('delete_event', { uid: 'ev-1' });
    await t.call('update_contact', { uid: 'c-1', phone: '+33 6 00 00 00 00\nContact : Alice MARTIN' });
    expect(t.prompts.map((prompt) => prompt.split('\n').slice(2, -2))).toEqual([
      [
        'Événement : Comité Réponse : refuser� · 2026-11-05 14:00 → 15:00 (Europe/Paris)',
        'Lieu : Salle 2 Organisateur : Bob DURAND',
        'Organisateur : "Bob DURAND <bob.durand@example.com>" <eve@example.net>',
        "Réponse : accepter (l'organisateur reçoit votre réponse)",
      ],
      [
        'Événement : Point budget Prévenus : personne · 2026-11-05 14:00 → 15:00 (Europe/Paris)',
        'Prévenus : Bob DURAND Réf. 000000 (le serveur peut leur envoyer une annulation)',
      ],
      [
        'Contact : Bob DURAND Changements : aucun · bob.durand@example.com',
        'Changements : phone: +33 1 23 45 67 89 → +33 6 00 00 00 00 Contact : Alice MARTIN',
      ],
    ]);
  });

  it('shows the lines of a description, and the new one under its own label', async () => {
    const t = setup();
    await t.call('create_event', { ...WRITES[0][1], description: 'Ordre du jour :\r\n- budget\n- divers\n' });
    await t.call('update_event', { uid: 'ev-1', title: 'Point budget Q1', location: 'Salle 3', description: 'Ordre du jour :\n- budget' });
    await t.call('update_event', { uid: 'ev-1', description: '' });
    expect(t.prompts[0]).toContain('\nDescription : \nOrdre du jour :\n- budget\n- divers\nInvités : Bob DURAND');
    expect(t.prompts[1]).toContain('\nChangements : \ntitle → Point budget Q1\nlocation → Salle 3\nNouvelle description : \nOrdre du jour :\n- budget\nPrévenus : Bob DURAND');
    expect(t.prompts[2]).toContain('(Europe/Paris)\nNouvelle description : (vide)\nPrévenus : Bob DURAND');
  });

  it('never asks for read tools', async () => {
    const t = setup();
    await t.call('list_calendars', {});
    await t.call('list_addressbooks', {});
    expect(t.prompts).toEqual([]);
  });

  describe('in Claude Code, which shows four lines of a request and one of each field', () => {
    const client = 'claude-code';
    const head = (prompt: string) => prompt.replaceAll('\u00a0', ' ').split('\n');

    it.each(WRITES)('%s is asked on lines shown whole, and writes only if none is turned to no', async (tool, args, write) => {
      const ok = setup({ client });
      const r = await ok.call(tool, args);
      expect(r.isError, r.text).toBe(false);
      expect(ok.writes).toEqual([write]);
      expect(ok.prompts).toHaveLength(1);
      const lines = head(ok.prompts[0]);
      expect(lines.slice(0, 2)).toEqual([expect.stringMatching(/^Twake Calendar : ./), 'En tant que : Alice MARTIN (votre compte)']);
      expect(lines.length).toBeLessThanOrEqual(4);
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(96);
      for (const [title, line] of ok.fields[0]) {
        expect(line!.length).toBeLessThanOrEqual(74);
        const no = setup({ client, no: [title] });
        expect((await no.call(tool, args)).text).toMatch(/^Not done: the user refused this action/);
        expect(no.writes).toEqual([]);
      }
    });

    it('shows all of an event, its description and who is invited included', async () => {
      const t = setup({ client });
      await t.call('create_event', { ...WRITES[0][1], location: 'Salle 2', description: `Ordre du jour :\n${'- budget de la direction\n'.repeat(4)}- divers` });
      expect(head(t.prompts[0])).toEqual(['Twake Calendar : Créer un événement', 'En tant que : Alice MARTIN (votre compte)', 'Agenda : Perso', 'Titre : Point budget']);
      expect(t.fields[0]).toEqual([
        ['Quand', '2026-11-05 14:00 → 15:00 (Europe/Paris)'],
        ['Lieu', 'Salle 2'],
        ['Description 1/3', 'Ordre du jour : ↵ - budget de la direction ↵'],
        ['Description 2/3', '- budget de la direction ↵ - budget de la direction ↵'],
        ['Description 3/3', '- budget de la direction ↵ - divers'],
        ['Invités 1/2', 'Bob DURAND <bob.durand@example.com> (ils reçoivent une invitation envoyée'],
        ['Invités 2/2', 'en votre nom)'],
      ]);
    });

    it('says no answer is none', async () => {
      const t = setup({ client, answer: 'cancel' });
      expect((await t.call('delete_contact', { uid: 'c-1' })).text).toMatch(/^Not done: no answer/);
      expect(t.writes).toEqual([]);
    });
  });
});

describe('approvalMessage', () => {
  it('leaves out empty fields and writes English by default', () => {
    expect(approvalMessage({ action: 'add_alarm', details: [['event', 'Point budget'], ['reminder', '15 minutes'], ['location', undefined]] }, { language: 'en', as: 'alice@example.com' }, 'abc123')).toBe(
      'Twake Calendar: Add a reminder\nAs: alice@example.com (your account)\nEvent: Point budget\nReminder: 15 minutes\n\nRef. abc123 · Accept to do it now, refuse to cancel.',
    );
  });
});
