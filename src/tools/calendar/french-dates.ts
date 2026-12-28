/**
 * Dates and times written in French, read whole or not at all.
 *
 * chrono-node has a French locale, but it keeps what it knows of an expression and drops the rest: it reads
 * "après-demain" as "demain" and "mercredi 6" as Wednesday at 6:00. In a calendar a wrong day is worse than
 * a refusal, after which the caller asks again.
 */

import { firstEndDay, type PeriodStart } from './period-end.js';

const NEAR_DAYS = new Map([['avant-hier', -2], ['hier', -1], ["aujourd'hui", 0], ['demain', 1], ['apres-demain', 2]]);
const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const NUMBERS = new Map([
  ['un', 1], ['une', 1], ['deux', 2], ['trois', 3], ['quatre', 4], ['cinq', 5], ['six', 6], ['sept', 7], ['huit', 8], ['neuf', 9], ['dix', 10], ['quinze', 15],
]);
/** The hour each part of the day stands for, as chrono-node has it in French, then the first and last hours it covers */
const PARTS_OF_DAY = new Map([['matin', [8, 0, 12]], ['apres-midi', [14, 12, 18]], ['soir', [18, 17, 24]]]);
const WHOLE_DAY = [12, 0, 24];

const WEEKDAY = `(${WEEKDAYS.join('|')})`;
const MONTH = '(jan(?:v(?:ier)?)?|fev(?:r(?:ier)?)?|mars|avr(?:il)?|mai|juin|juil(?:let)?|aout|sep(?:t(?:embre)?)?|oct(?:obre)?|nov(?:embre)?|dec(?:embre)?)';
const NUMBER = `(\\d{1,3}|${[...NUMBERS.keys()].join('|')})`;
const CLOCK = '(?:(?:a|vers) )?([01]?\\d|2[0-4]) ?h(?:eures?)?(?: ?([0-5]\\d))?';

// They read what uniform() writes
const DAYS_AWAY = new RegExp(`^(dans|il y a) ${NUMBER} (jour|semaine)s?$`);
const NAMED_DAY = new RegExp(`^(?:le |ce )?${WEEKDAY}(?: (prochain|dernier|passe))?$`);
const DATE = new RegExp(`^(?:le )?(?:${WEEKDAY} )?(?:le )?(1er|0?[1-9]|[12]\\d|3[01])(?:/(0?[1-9]|1[0-2])(?:/((?:20)?\\d{2}))?)?$`);
const TIME_AWAY = new RegExp(`^dans ${NUMBER} ?(h(?:eure)?|min(?:ute)?)s?$`);
const DAY_AND_TIME = new RegExp(`^(.*?)(?:(?:^| )(?:dans (?:la |l')|en )?(${[...PARTS_OF_DAY.keys()].join('|')})(?:ee)?)?(?:(?:^| )${CLOCK})?$`);
const FROM_TIME_TO_TIME = new RegExp(` (?:de |entre )?${CLOCK}(?: (?:a|et) | ?- ?)${CLOCK}$`);
const FROM_DAY_TO_DAY = /^(?:(?:la )?semaine )?(?:(?:du )?(.+) (?:au|-) (.+)|d(?:e |')(.+) a (.+)|entre (.+) et (.+))$/;
const WEEK_OF = /^(?:la )?semaine du (.+)$/;
const WHOLE_MONTH = new RegExp(`^(?:en |(?:le )?mois d(?:e |'))?${MONTH}(?: (\\d{4}))?$`);

const FRENCH_LETTER = /[àâçéèêëîïôûù]/i;
const FRENCH_WORDS = [
  ...NEAR_DAYS.keys(), ...WEEKDAYS, ...MONTHS, 'janv', 'fevr?', 'avr', 'juil','matin(?:ee)?', 'midi', 'soir(?:ee)?', 'minuit',
  'heures?', 'demie', 'moins', 'jours?', 'semaines?', 'mois', 'maintenant', 'dans', 'entre', 'avant', 'fin', 'prochaine?s?', 'derni(?:er|ere)s?',
  '(?:le|du|au) \\d+(?:er)?',
  // "mar 5" is also 5 March in English
  '(?:lun|mer|jeu|ven|sam|dim|mar(?=\\.? \\d+/))\\.? \\d+',
];
/** "14h30", alone or after a date that English writes the same way: "26/12/2026 14h30", "5 oct 14h30" */
const FRENCH_TIME = '^(?:[\\d /.h-]|jan|mar|sept?|oct|nov|dec|a|vers)*\\d ?h(?: ?\\d{2})?$';
const FRENCH = new RegExp(`\\b(?:${FRENCH_WORDS.join('|')})\\b|${FRENCH_TIME}`);

/** Lower case, without accents, with plain apostrophes, hyphens and spaces */
function plain(expression: string): string {
  return expression
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .replace(/[\u2010-\u2014]/g, '-')
    .replace(/[\s,]+/g, ' ')
    .trim();
}

export function isFrench(expression: string): boolean {
  return FRENCH_LETTER.test(expression.normalize('NFC')) || FRENCH.test(plain(expression));
}

const monthNumber = (name: string) => MONTHS.findIndex((month) => month.startsWith(name)) + 1;
const toNumber = (text: string) => NUMBERS.get(text) ?? Number(text);

/** One way to write each thing: "5 janvier 2027" as "5/1/2027", "2027-01-05" as "05/01/2027", "14:30" as "14h30", "midi" as "12h" */
function uniform(expression: string): string {
  return plain(expression)
    .replace(/\b(avant|apres) (?=hier|demain|midi)/g, '$1-')
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3/$2/$1')
    .replace(new RegExp(`(\\d|1er) ${MONTH}\\b\\.?(?: (?=\\d{4}))?`, 'g'), (match, day: string, name: string) =>
      `${day}/${monthNumber(name)}${match.endsWith(' ') ? '/' : ''}`)
    .replace(/\b(\d{1,2}):(\d{2})(?::00)?\b/g, '$1h$2')
    .replace(/(?<!-)\bmidi\b/g, '12h')
    .replace(/\bminuit\b/g, '24h');
}

const noon = (date: Date, days = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
/** The first such weekday from a day on, and the last one up to it */
const weekdayFrom = (day: Date, weekday: number) => noon(day, (weekday - day.getDay() + 7) % 7);
const weekdayUntil = (day: Date, weekday: number) => noon(day, -((day.getDay() - weekday + 7) % 7));

/**
 * Noon of the day a text names, or null. What it leaves out, the week, the month or the year, is the next one from
 * a day on, today by default, or the last one until a day.
 */
function readDay(text: string, now: Date, { from = noon(now), until }: { from?: Date; until?: Date } = {}): Date | null {
  const near = NEAR_DAYS.get(text);
  if (near !== undefined) return noon(now, near);

  const away = DAYS_AWAY.exec(text);
  if (away) {
    const [, way, number, unit] = away;
    const count = toNumber(number);
    // "huit jours" is a week and "quinze jours" two: by the count, a day too many
    if (unit === 'jour' && (count === 8 || count === 15)) return null;
    const days = unit === 'semaine' ? count * 7 : count;
    return noon(now, way === 'dans' ? days : -days);
  }

  const named = NAMED_DAY.exec(text);
  if (named) {
    const [, name, which] = named;
    const weekday = WEEKDAYS.indexOf(name);
    if (which === 'prochain') return weekdayFrom(noon(now, 1), weekday);
    if (which) return weekdayUntil(noon(now, -1), weekday);
    return until ? weekdayUntil(until, weekday) : weekdayFrom(from, weekday);
  }

  const date = DATE.exec(text);
  if (!date) return null;
  const [, weekday, day, month, year] = date;
  const dayOfMonth = parseInt(day, 10);
  const around = until ?? from;
  // The months or years around, as far as 29 February needs
  const found = (year ? [0] : until ? [0, -1] : [0, 1, 2, 3, 4, -1, -2, -3, -4])
    .map((n) =>
      month
        ? new Date(year ? Number(year.padStart(4, '20')) : around.getFullYear() + n, Number(month) - 1, dayOfMonth, 12)
        : new Date(around.getFullYear(), around.getMonth() + n, dayOfMonth, 12),
    )
    .filter((candidate) => candidate.getDate() === dayOfMonth); // no 31 April
  const fits = (candidate?: Date): candidate is Date =>
    !!candidate && (!weekday || candidate.getDay() === WEEKDAYS.indexOf(weekday));
  const last = found.find((candidate) => (until ? candidate <= until : candidate < from));
  if (until) return fits(last) ? last : null;
  const next = found.find((candidate) => candidate >= from);
  if (fits(next)) return next;
  // "mercredi 16", said on Friday 25, is the last one: it is nearer, and only it falls on a Wednesday
  return fits(last) && (!next || +from - +last < +next - +from) ? last : null;
}

/** The time a text gives or, when it gives none, the usual hour, then the first and last hours it covers */
interface Moment {
  at: Date;
  from: Date;
  to: Date;
}

/** @param earliest - The earliest a weekday can be: now, or the first day on which a period can end */
function readMoment(text: string, now: Date, earliest = now): Moment | null {
  const time = (at: Date): Moment => ({ at, from: at, to: at });
  if (text === 'maintenant') return time(new Date(now));
  const away = TIME_AWAY.exec(text);
  if (away) return time(new Date(now.getTime() + toNumber(away[1]) * (away[2].startsWith('h') ? 3_600_000 : 60_000)));

  const [, dayText, part, hours, minutes] = DAY_AND_TIME.exec(text)!;
  const [, weekday, which] = NAMED_DAY.exec(dayText) ?? [];
  const isBareWeekday = weekday && !which;
  // "ce soir", "à 14h": today
  const day = (part || hours) && /^(?:cet?|cette)?$/.test(dayText) ? noon(now) : readDay(dayText, now, isBareWeekday ? { from: noon(earliest) } : {});
  if (!day) return null;

  const [usual, from, to] = PARTS_OF_DAY.get(part) ?? WHOLE_DAY;
  const on = (date: Date): Moment | null => {
    const at = (hour: number, minute = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute);
    if (!hours) return { at: at(usual), from: at(from), to: at(to) };
    // "demain soir à 8h" is 20:00
    const said = Number(hours);
    const hour = [said, said % 12 ? said + 12 : said].find((candidate) => from <= candidate && candidate <= to);
    return hour === undefined ? null : time(at(hour, Number(minutes ?? 0)));
  };
  const moment = on(day);
  // "vendredi à 10h", said on a Friday afternoon, is next week's
  return moment && isBareWeekday && moment.to < earliest ? on(noon(day, 7)) : moment;
}

/**
 * The date and time an expression gives, or null; as a side of a period, a day without a time counts whole
 *
 * @param start - The start of the period that it ends, from which to look for a weekday
 */
export function readFrenchMoment(expression: string, now: Date, side: keyof Moment = 'at', start?: PeriodStart): Date | null {
  return readMoment(uniform(expression), now, start && firstEndDay(start, now))?.[side] ?? null;
}

/** The first and last days an expression covers, or null */
export function readFrenchDays(expression: string, now: Date): { start: Date; end: Date } | null {
  const text = uniform(expression).replace(FROM_TIME_TO_TIME, '');
  const moment = readMoment(text, now);
  if (moment) return { start: moment.at, end: moment.at };

  const period = FROM_DAY_TO_DAY.exec(text);
  if (period) {
    const [first, last] = period.slice(1).filter(Boolean).map((side) => DAY_AND_TIME.exec(side)![1]);
    const startOf = (end: Date | null) => end && readDay(first, now, { until: end });
    const endOf = (start: Date | null) => start && readDay(last, now, { from: start });
    // "du 5 au 9 mars": the last 5th before 9 March
    let end = readDay(last, now);
    let start = startOf(end);
    if (WEEKDAYS.includes(last) || !start || +endOf(start)! !== +end!) {
      // "du 1er mars au 15", "de demain à mardi": the first 15th from 1 March on
      start = readDay(first, now);
      end = endOf(start);
    }
    return start && end && start <= end && +startOf(end)! === +start ? { start, end } : null;
  }

  const week = WEEK_OF.exec(text);
  if (week) {
    const day = readDay(week[1], now);
    const monday = day && weekdayUntil(day, 1);
    return monday && { start: monday, end: noon(monday, 6) };
  }

  const month = WHOLE_MONTH.exec(text);
  if (month) {
    const index = monthNumber(month[1]) - 1;
    const year = month[2] ? Number(month[2]) : now.getFullYear() + (index < now.getMonth() ? 1 : 0);
    return { start: new Date(year, index, 1, 12), end: new Date(year, index + 1, 0, 12) };
  }
  return null;
}
