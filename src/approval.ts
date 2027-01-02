/**
 * Prior approval of every write, asked by the server itself through MCP elicitation: the client shows
 * the user the exact action (event, dates, attendees who will be notified, contact) and the server acts
 * only on an explicit "accept". Fail closed: a client that cannot ask, a refusal, a timeout or an error
 * means nothing is written.
 */
import { randomBytes } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { asking, BATCH_REF, batchHook, cutsRequests, inFields, plainQuestion, saysYes, written } from './batch/index.js';
import type { Action as Shown, Answer, Detail, Question } from './batch/index.js';
import { seen, seenText } from './seen.js';
import { inclusiveEnd } from './tools/calendar/whole-days.js';

export type ApprovalMode = 'elicit' | 'client';
export type Language = 'en' | 'fr';

const ACTIONS = {
  create_event: { en: 'Create an event', fr: 'Créer un événement' },
  update_event: { en: 'Change an event', fr: 'Modifier un événement' },
  update_occurrence: { en: 'Change one occurrence of a recurring event', fr: "Modifier une occurrence d'un événement récurrent" },
  delete_event: { en: 'Delete an event (cannot be undone)', fr: 'Supprimer un événement (définitif)' },
  delete_occurrence: { en: 'Delete one occurrence of a recurring event', fr: "Supprimer une occurrence d'un événement récurrent" },
  add_alarm: { en: 'Add a reminder', fr: 'Ajouter un rappel' },
  remove_alarm: { en: 'Remove a reminder', fr: 'Retirer un rappel' },
  respond_to_invitation: { en: 'Answer an invitation', fr: 'Répondre à une invitation' },
  create_contact: { en: 'Create a contact', fr: 'Créer un contact' },
  update_contact: { en: 'Change a contact', fr: 'Modifier un contact' },
  delete_contact: { en: 'Delete a contact (no bin: cannot be undone)', fr: 'Supprimer un contact (pas de corbeille : définitif)' },
} as const;

const LABELS = {
  en: {
    as: 'As', calendar: 'Calendar', addressbook: 'Address book', event: 'Event', title: 'Title', when: 'When', location: 'Location',
    description: 'Description', recurrence: 'Repeats', attendees: 'Invited', notified: 'Notified', reminder: 'Reminder', answer: 'Answer',
    organizer: 'Organizer', contact: 'Contact', name: 'Name', email: 'Email', phone: 'Phone', organization: 'Organization', changes: 'Changes',
    new_description: 'New description', occurrence: 'Occurrence', all_day: 'all day', account: 'your account', ref: 'Ref.', footer: 'Accept to do it now, refuse to cancel.',
    invitation_sent: 'they receive an invitation sent in your name', update_sent: 'the server may send them the change',
    cancel_sent: 'the server may send them a cancellation', reply_sent: 'the organizer receives your answer',
    accepted: 'accept', declined: 'decline', tentative: 'maybe', all: 'all', empty: '(empty)',
  },
  fr: {
    as: 'En tant que', calendar: 'Agenda', addressbook: "Carnet d'adresses", event: 'Événement', title: 'Titre', when: 'Quand', location: 'Lieu',
    description: 'Description', recurrence: 'Récurrence', attendees: 'Invités', notified: 'Prévenus', reminder: 'Rappel', answer: 'Réponse',
    organizer: 'Organisateur', contact: 'Contact', name: 'Nom', email: 'E-mail', phone: 'Téléphone', organization: 'Organisation', changes: 'Changements',
    new_description: 'Nouvelle description', occurrence: 'Occurrence', all_day: 'journée entière', account: 'votre compte', ref: 'Réf.', footer: 'Acceptez pour le faire maintenant, refusez pour annuler.',
    invitation_sent: 'ils reçoivent une invitation envoyée en votre nom', update_sent: 'le serveur peut leur envoyer la modification',
    cancel_sent: 'le serveur peut leur envoyer une annulation', reply_sent: "l'organisateur reçoit votre réponse",
    accepted: 'accepter', declined: 'refuser', tentative: 'peut-être', all: 'tous', empty: '(vide)',
  },
} as const;

export type Action = keyof typeof ACTIONS;

/** The tools that ask through gate() before writing: the ones approve_batch accepts. */
export const WRITE_TOOLS = [
  'create_event',
  'update_event',
  'delete_event',
  'add_alarm',
  'remove_alarm',
  'respond_to_invitation',
  'create_contact',
  'update_contact',
  'delete_contact',
] as const;
export type Label = keyof (typeof LABELS)['en'];

/** The details with lines of their own. Any other value has one: a title or a name may come from anyone, who would add lines to the request. */
const TEXTS: readonly Label[] = ['description', 'new_description'];

/** What names an action in a list: the event or the contact it touches, or the one it creates. */
const ABOUT: readonly Label[] = ['event', 'contact', 'title', 'name'];

export interface ApprovalRequest {
  action: Action;
  /** A label key, then its value, or several, one a line; undefined or empty values are left out. */
  details: [Label, string | (string | undefined)[] | undefined][];
}

export interface ApprovalOptions {
  mode: ApprovalMode;
  language: Language;
  timeoutMs: number;
  /** Who the writes are made as, e.g. the organizer name or the account e-mail. */
  as?: string;
  timeZone?: string;
}

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

/** The request in the user's words. */
function asShown(req: ApprovalRequest, { language, as }: Pick<ApprovalOptions, 'language' | 'as'>): Shown {
  const L = LABELS[language];
  const details: Detail[] = as ? [[L.as, `${as} (${L.account})`]] : [];
  for (const [label, given] of req.details) {
    const value = [given]
      .flat()
      .map((one = '') => (TEXTS.includes(label) ? seenText(one, language) : seen(one)))
      .filter(Boolean)
      .join('\n');
    if (value) details.push([L[label], value]);
  }
  return { title: written(['Twake Calendar', ACTIONS[req.action][language]], language), details, about: ABOUT.map((label) => L[label]) };
}

export function approvalMessage(req: ApprovalRequest, opts: Pick<ApprovalOptions, 'language' | 'as'>, ref: string): string {
  const L = LABELS[opts.language];
  const { title, details } = asShown(req, opts);
  return [title, ...details.map((detail) => written(detail, opts.language)), '', `${L.ref} ${ref} · ${L.footer}`].join('\n');
}

/** "Bob DURAND <bob@example.com>": a name that could pass for another address, or for several, is between quotes. */
export const person = ({ name, email }: { name?: string; email: string }): string =>
  name ? `${/[<>@,;:"]/.test(name) ? JSON.stringify(name) : name} <${email}>` : email;

export class Approver {
  constructor(
    private readonly server: Server,
    readonly opts: ApprovalOptions,
  ) {}

  label(key: Label): string {
    return LABELS[this.opts.language][key];
  }

  /** `YYYY-MM-DD HH:mm` (or the date alone for all-day events) in the user's time zone. */
  date(d: Date, allDay = false): string {
    const tz = this.opts.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: allDay ? undefined : tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        .formatToParts(d)
        .map((x) => [x.type, x.value]),
    );
    return allDay ? `${p.year}-${p.month}-${p.day}` : `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  }

  /** Start → end, the end shortened when on the same day, with the time zone. */
  span(start: Date, end: Date, allDay = false): string {
    if (allDay) {
      const last = inclusiveEnd(end, true);
      const a = this.date(start, true);
      const b = this.date(last < start ? start : last, true);
      return `${a === b ? a : `${a} → ${b}`} (${this.label('all_day')})`;
    }
    const a = this.date(start);
    const b = this.date(end);
    const tz = this.opts.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    return `${a} → ${b.slice(0, 10) === a.slice(0, 10) ? b.slice(11) : b} (${tz})`;
  }

  /** One line naming an event: title · when. */
  eventLine(e: { summary: string; startDate: Date; endDate: Date; allDay?: boolean }): string {
    return `${e.summary} · ${this.span(e.startDate, e.endDate, Boolean(e.allDay))}`;
  }

  /** A text that replaces another: an empty one is said. */
  newText(text: string | undefined): string | undefined {
    return text === undefined || text.trim() ? text : this.label('empty');
  }

  /** Attendees who will be notified, with the reason. */
  notified(people: string[], why: 'invitation_sent' | 'update_sent' | 'cancel_sent'): string | undefined {
    return people.length ? `${people.join(', ')} (${this.label(why)})` : undefined;
  }

  /**
   * Ask the user. Returns null when they accepted (go ahead), or the tool result to send back
   * when nothing must be written.
   */
  async gate(req: ApprovalRequest): Promise<ToolResult | null> {
    const shown = asShown(req, this.opts);
    // a call approved in a batch whose text did not change goes through; approve_batch describing it stops here
    if (batchHook(() => ({ ...shown, text: approvalMessage(req, this.opts, BATCH_REF) })) === 'approved') return null;
    if (this.opts.mode === 'client') return null;
    if (!this.server.getClientCapabilities()?.elicitation) {
      return {
        content: [
          {
            type: 'text',
            text:
              'Not done: this MCP client cannot ask the user for approval (no elicitation support), so mcp-twake-dav refuses to write. ' +
              'Use a client that supports elicitation, or set DAV_APPROVAL=client only if the client itself confirms every write tool with the user.',
          },
        ],
        isError: true,
      };
    }
    const question = cutsRequests(this.server.getClientVersion())
      ? inFields(shown, this.opts.language)
      : plainQuestion(approvalMessage(req, this.opts, randomBytes(3).toString('hex')));
    asking();
    const answer = await this.ask(question);
    if (saysYes(answer, question)) return null;
    return {
      content: [
        {
          type: 'text',
          text:
            answer.action === 'cancel'
              ? 'Not done: no answer to the approval request (dismissed, timed out or nobody available), nothing was changed. Do not retry on your own.'
              : 'Not done: the user refused this action, nothing was changed. Do not retry unless they ask again.',
        },
      ],
    };
  }

  /** Puts a question to the user, one action or a batch: a request that fails, or that nobody answers, is a cancel. */
  async ask(question: Question): Promise<Answer> {
    try {
      const { action, content } = await this.server.elicitInput({ mode: 'form', ...question }, { timeout: this.opts.timeoutMs });
      return { action, content };
    } catch {
      return { action: 'cancel' };
    }
  }
}

const approvers = new WeakMap<McpServer, Approver>();

export function setApprover(server: McpServer, opts: ApprovalOptions): Approver {
  const a = new Approver(server.server, opts);
  approvers.set(server, a);
  return a;
}

/** The server's approver; one that was never configured asks with the defaults (fail closed). */
export function approverFor(server: McpServer): Approver {
  let a = approvers.get(server);
  if (!a) a = setApprover(server, { mode: 'elicit', language: 'en', timeoutMs: 600_000 });
  return a;
}
