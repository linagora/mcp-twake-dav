/**
 * Dates and times written in English or in ISO 8601, which chrono-node reads.
 *
 * It reads "05/01/2027" as Americans write it, 1 May, where most of the world writes 5 January. In a calendar a wrong
 * day is worse than a refusal, after which the caller asks again.
 */

import * as chrono from 'chrono-node';
import { firstEndDay, WEEKDAY, type PeriodStart } from './period-end.js';

/** The two numbers of "05/01", with or without a year, or those of "05-01-2027" and "05.01.2027": without one, "10.05" is a time */
const DAY_AND_MONTH = /(?<![\d/.-])(?<first>\d{1,2})(?:\/|(?<separator>[.-])(?=\d{1,2}\k<separator>\d))(?<second>\d{1,2})(?!\d)/g;

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?';
const DAY_NUMBER = '\\d{1,2}(?:st|nd|rd|th)?';
/** "5 January", "January 5th", "2027-01-05" and "31/12/2026", but not the date of "2027-01-05T14:00" */
const DATE = `(?:${DAY_NUMBER}(?: of)? ${MONTH}|${MONTH} ${DAY_NUMBER}|\\d{4}-\\d\\d-\\d\\d(?!T)|\\d{1,2}/\\d{1,2}/\\d{4})`;

/** What comes before a length: "in 2h", "in about 2h", "1 day, 2h", "in 2,5h", "now + 2h" */
const BEFORE_A_LENGTH = [
  '\\b(?:in|within|for|lasting|next|last|past|after|every|plus|minus|least|most)(?: (?:about|around|roughly|approximately|just))? ',
  '(?:\\d ?|\\b(?:a|one) )(?:days?|weeks?|months?|years?|hours?),?(?: and)? ',
  '[\\w:.]|\\d,',
  '\\+ ?|(?:^|\\bnow ?)- ?| -',
].join('|');
const TIME_ZONE = '(?:utc|gmt|ces?t|[ecmp][sd]t)\\b';
/** What comes after a time: "14h30 on Friday", "14h-16", "14h CET". Anything else comes after a length: "2h meeting", "2h ago" */
const AFTER_A_TIME = [
  '[,;.)]|$',
  ' ?- ?\\d',
  ' for \\d+ ?[hm]',
  ` (?:(?:to|on|today|tonight|tomorrow|yesterday|this|next|last|previous)\\b|${WEEKDAY}|${DATE}|${TIME_ZONE})`,
].join('|');
/** The time that comes after a length: "2h, tomorrow at 3pm" */
const LATER_TIME = '.*(?: at (?:\\d|noon|midday)|\\d ?[ap]m\\b|:\\d\\d)';
/** "14h30" and "9h", as French writes a time. Also "24h", as 24:00, which chrono-node refuses: it would leave "24h" out */
const TIME_WITH_H = new RegExp(
  `(?<!${BEFORE_A_LENGTH})([01]?\\d|2[0-4])h([0-5]\\d)?(?:(?<=\\bat [\\dh]+)(?!\\w)|(?=${AFTER_A_TIME})(?!${LATER_TIME}))`,
  'gi',
);

/** What comes before a number that is a day: "January 12", "31/12", "2027-01-12", but not "5 January 12" */
const BEFORE_A_DAY = `(?<!(?<![\\d:.h])${DAY_NUMBER}(?: of)? )${MONTH} |\\d[/.]|-\\d\\d-`;
/** What comes after one: "12 January", "12th", "12/01", but not "12 January 5" */
const AFTER_A_DAY = ` (?:of )?${MONTH}(?! ${DAY_NUMBER}\\b(?!:))|[:/.-]?\\w`;

/** The hour of "12 noon", which chrono-node takes for the year 2012 in "January 5 12 noon". In "January 12 noon", it is the day */
const TWELVE = new RegExp(`(?<!${BEFORE_A_DAY})\\b12 (?=noon|midday|midnight)`, 'gi');

const HOUR = '(?:1[0-2]|[1-9])(?:[:.]\\d\\d)?';
const AM_OR_PM = ' ?[ap]m\\b';
const TIME = `${HOUR}(?:${AM_OR_PM})?|noon|midday`;
/** "2:30 to 4pm", but not "9:30 to midnight", which may start in the morning or in the evening */
const TWO_TIMES = new RegExp(`(?<!${BEFORE_A_DAY}|[\\d:.+-])\\b(${TIME}|midnight)((?: o\\W?clock)?(?: to | ?- ?))(${TIME})(?!${AFTER_A_DAY})`, 'gi');
/** "January 5 - 7pm" and "January 5 - 19:00", where chrono-node reads the times 5:00 to 19:00 */
const DAY_THEN_TIME = new RegExp(`(?<=\\b${MONTH} ${DAY_NUMBER}) ?- ?(?=${HOUR}${AM_OR_PM}|\\d{1,2}:\\d\\d)`, 'gi');
/** The hyphen of "GMT-05:00" */
const OFFSET = '(?<=\\b(?:utc|gmt) ?)-(?=\\d{1,2}(?::?\\d\\d)?\\b(?! ?[ap]m\\b))';
/** The hyphen of "9h30-5pm", "Dec 29-11am" and "Dec 29-17:00", which chrono-node takes for the one of a time zone. "09:00-05:00" has one. */
const HYPHEN = new RegExp(`(?<=\\w)(?!${OFFSET})-(?=${HOUR}${AM_OR_PM}|\\d{1,2}h|(?<!:\\d\\d(?:\\.\\d+)?-)\\d{1,2}:\\d\\d|\\d{4}-\\d\\d-\\d\\d)`, 'gi');
/** The time of "4pm on Friday", but not the one of "Friday 4pm" */
const TIME_FIRST = new RegExp(
  `^(?:\\d{1,2}(?:[:.]\\d\\d)?(?:${AM_OR_PM})?|noon|midday)(?: ${TIME_ZONE}(?:[+-]\\d{1,2}(?::?\\d\\d)?)?)?(?!${AFTER_A_DAY})(?=,? )`,
  'i',
);

/** "14:30 January 5", where chrono-node reads 30 January, and "January 5 5pm 2026-12-31", where it takes 2026 for the year of 5 January */
const TIME_THEN_DATE = new RegExp(`(?<=\\d:\\d\\d|\\d${AM_OR_PM}) (?=${DATE})`, 'gi');

const PREVIOUS_WEEKDAY = new RegExp(`\\bprevious (?=${WEEKDAY})`, 'gi');

/** "past" may also be the one of "half past two" */
const LAST = new RegExp(`\\b(?:last\\b|past ${WEEKDAY})`, 'i');

/** What makes a weekday another one than the first to come */
const WHICH = new RegExp(`\\b(?:last|next|past) (?=${WEEKDAY})`, 'i');

/** "between 5 and 7 January", but not "between 2 and 4", which may be in the morning or in the afternoon */
const BETWEEN = new RegExp(`\\bbetween (?!\\d+ and \\d+(?![\\w:]| ?[ap]m\\b| (?:of )?${MONTH}))(.+?) and `, 'gi');

/** What stands between the two sides of a period. A hyphen may also be the one of a date, "2027-01-05", or a minus sign: "now - 2h" */
const LINK = new RegExp(` to |(?<!^now ?)(?!${OFFSET})(?:(?<!\\d)-|-(?!\\d))`, 'gi');

/** The two sides of a period, each of them a day, a time, or both */
type Sides = [from: chrono.ParsedResult, to: chrono.ParsedResult];

/** "2:30 to 4pm" as "2:30pm to 4pm": of two times, the one that does not say so is in the half of the day that makes 12 hours at most */
function withBothHalves(times: string, from: string, link: string, to: string): string {
  const isMute = (time: string) => /\d$/.test(time);
  if (isMute(from) === isMute(to)) return times;
  const inHalf = (half: 'am' | 'pm') => [from, to].map((time) => (isMute(time) ? time + half : time));
  const [start, end] = inHalf('am').map((time) => chrono.parseDate(time, new Date(2000, 0, 1))!);
  const hours = (24 + (+end - +start) / 3_600_000) % 24;
  return inHalf(hours > 0 && hours <= 12 ? 'am' : 'pm').join(link);
}

/** A period as "X to Y" or "X - Y": chrono-node takes "January 5 through 7" for times, and "January 5–7" for the 5th alone */
function uniform(expression: string): string {
  return expression
    .replace(/\s+/g, ' ')
    .replace(/^ |[ ,;.]+$/g, '')
    // chrono-node takes "January 5, 10 p.m." for the year 2010
    .replace(/(?<=\d ?)([ap])\.m\b\.?/gi, '$1m')
    .replace(/\b(\d{1,4})[–—](\d{1,2})[–—](?=\d)/g, '$1-$2-')
    .replace(/ ?[–—] ?/g, ' - ')
    .replace(HYPHEN, ' - ')
    .replace(/ (?:until|till|through) /gi, ' to ')
    .replace(BETWEEN, '$1 to ')
    .replace(TWELVE, '')
    .replace(TWO_TIMES, withBothHalves);
}

/**
 * The expression as chrono-node knows how to read it
 *
 * @throws When the day and the month of one of its dates may be the other way round
 */
function forChrono(expression: string): string {
  // "the 5th to the 7th of January" would be the 7th alone
  const text = uniform(expression).replace(/\bthe (?=\d)/gi, '');
  for (const { groups } of text.matchAll(DAY_AND_MONTH)) {
    const [first, second] = [Number(groups!.first), Number(groups!.second)];
    if (first <= 12 && second <= 12 && first !== second) {
      throw new Error(`Ambiguous date in "${expression}": the day or the month may come first. Write it as YYYY-MM-DD.`);
    }
  }
  const withColon = text.replace(TIME_WITH_H, (_, hour: string, minute = '00') => `${hour}:${minute}`);
  const [read] = withColon === text ? [] : chrono.parse(withColon);
  // The time of "Christmas at 14h", which chrono-node would read alone, would be the one of today
  const isAlone = read && !hasDay(read.start) && read.text.length < withColon.length;
  return (isAlone ? text : withColon)
    .replace(DAY_THEN_TIME, ' at ')
    .replace(TIME_THEN_DATE, ' on ')
    .replace(PREVIOUS_WEEKDAY, 'last ');
}

/** The sides of a period, if chrono-node reads the whole of each. When it reads them together, it loses the day or the time of many. */
function sidesOf(expression: string, now: Date): Sides | undefined {
  // chrono-node reads "Tuesday from 9am", but not "Tuesday from midnight"
  const text = uniform(expression).replace(/^from |(?<= )from (?=mid|noon)/i, '');
  for (const { 0: link, index } of text.matchAll(LINK)) {
    const from = readSide(text.slice(0, index), now);
    // Midnight is the end of its last day
    const to = from && readSide(text.slice(index + link.length).replace(/\bmidnight\b/i, '23:59'), now);
    if (!from || !to) continue;
    // "Tuesday - 14h" and "2pm - January 5" are a time
    const isTimeOf = (day: chrono.ParsedResult, time: chrono.ParsedResult) => !day.start.isCertain('hour') && !hasDay(time.start);
    if (link === '-' && (isTimeOf(from, to) || isTimeOf(to, from))) continue;
    // "9am to 5pm EST" has one time zone, and "Monday to Friday next week" one week
    const isShared = ({ text, start }: chrono.ParsedResult) => start.isCertain('timezoneOffset') || /\w (?:this|next|last) week\b/i.test(text);
    if (isShared(from) || !isShared(to)) return withDayFirst([from, to], now);
  }
  return undefined;
}

/** "10pm to 2am on Friday" as "10pm on Friday to 2am". But "6pm to noon on Sunday" ends on that Sunday, as "6pm to Sunday noon". */
function withDayFirst([from, to]: Sides, now: Date): Sides {
  const [time] = TIME_FIRST.exec(to.text) ?? [];
  const isUntilNoon = /^[nm]/i.test(time ?? '') && from.start.get('hour')! >= 12;
  if (!time || isUntilNoon || hasDay(from.start) || !hasDay(to.start)) return [from, to];
  const start = readSide(from.text + to.text.slice(time.length), now);
  const end = readSide(time, now) ?? readSide(`${time}:00`, now);
  return start && end ? [start, end] : [from, to];
}

function readSide(expression: string, now: Date): chrono.ParsedResult | undefined {
  const text = forChrono(expression);
  const [side] = chrono.parse(text, now);
  if (!side || side.text.length < text.length) return undefined;
  // "Monday to Friday 9am to 5pm" ends on that Friday
  if (side.end && +midnight(side.end.date()) !== +midnight(side.start.date())) return undefined;
  return hasDay(side.start) || side.start.isCertain('hour') ? side : undefined;
}

function hasDay(date: chrono.ParsedComponents): boolean {
  return date.isCertain('day') || date.isCertain('weekday');
}

function isWeekday(date: chrono.ParsedComponents): boolean {
  return date.isCertain('weekday') && !date.isCertain('day');
}

/** Midnight, some days after a date or before it */
function midnight(date: Date, days = 0): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Whether a date falls on the weekday it is given with: "Tue, Dec 22" does in 2026, and not in 2027 */
function isOnItsWeekday({ start }: chrono.ParsedResult): boolean {
  return !start.isCertain('weekday') || start.get('weekday') === start.date().getDay();
}

/** Whether a time, a part of a day, a day or a period is over */
function isOver({ text, start, end }: chrono.ParsedResult, now: Date): boolean {
  // "Monday to Friday 5" is the next Monday
  if (end && isWeekday(start) && start.date() < midnight(now)) return true;
  const limit = end ?? start;
  const until = limit.date();
  if (limit.isCertain('day')) {
    // The next "December 28 at 9am" is a year away: it lasts until the evening
    until.setHours(23, 59, 59, 999);
  } else if (!limit.isCertain('hour')) {
    // "this morning" is the one of today, even in the evening
    const part = /(?<!\bthis )\b(morning|afternoon)\b/i.exec(text)?.[1].toLowerCase();
    until.setHours(part === 'morning' ? 11 : part === 'afternoon' ? 17 : 23, 59, 59, 999);
  }
  return until < now;
}

/** The nearest dates, but a weekday is the next one from a day on, or the one before with "last" */
function readDates(text: string, now: Date, start?: PeriodStart): chrono.ParsedResult[] {
  const nearest = chrono.parse(text, now);
  if (!nearest.length || !isWeekday(nearest[0].start) || LAST.test(text)) return nearest;

  // "next Friday" counts from today
  const from = start && !/\bnext\b/i.test(text) ? firstEndDay(start, now) : now;
  const found = chrono.parse(text, from);
  return isOver(found[0], from) ? chrono.parse(text, midnight(from, 7)) : found;
}

/** Whether a side is one day only, even past: "last Monday", or a date with its year, as "yesterday" */
function isFixed({ text, start }: chrono.ParsedResult): boolean {
  return LAST.test(text) || start.isCertain('year');
}

/** @throws When chrono-node finds none: the next "February 29" may be four years away */
function readFirst(text: string, day: Date, forwardDate: boolean): chrono.ParsedResult {
  const [first] = chrono.parse(text, day, { forwardDate });
  if (!first) throw new Error(`No "${text}" comes in the next year. Write it with its year, as YYYY-MM-DD.`);
  return first;
}

/**
 * The start and the end of a period
 *
 * @param hasBegun - Whether it may have begun, as "Saturday 9am to Monday" said on that Saturday in the afternoon. Else, it is the next one.
 */
function readPeriod([from, to]: Sides, now: Date, hasBegun: boolean): { start: chrono.ParsedResult; end: chrono.ParsedResult } {
  const readFromNow = ({ text, start }: chrono.ParsedResult) =>
    isWeekday(start) ? readDates(text, now, hasBegun ? { date: now } : undefined)[0] : readFirst(text, now, !hasBegun);
  // The first one from a day on
  const readFrom = ({ text }: chrono.ParsedResult, day: Date) => readFirst(text.replace(WHICH, ''), day, true);

  const start = readFromNow(from);
  const first = from.start.isCertain('hour') ? start.start.date() : midnight(start.start.date());
  if (!hasDay(to.start)) {
    const end = readFrom(to, midnight(first));
    return { start, end: end.start.date() < first ? readFrom(to, midnight(first, 1)) : end };
  }
  if (isWeekday(to.start) && !isFixed(to)) {
    // "today to Saturday 9am", said on a Saturday, is a week, but "Saturday 9am to Saturday 5pm" is a day
    const after = from.start.isCertain('hour') && to.start.isCertain('hour') ? new Date(+first + 1) : midnight(first, 1);
    const [end] = readDates(to.text, now, { date: after, expression: from.text });
    // The Monday of "Friday to next Monday" comes after that Friday
    return { start, end: end.start.date() < after ? readFrom(to, after) : end };
  }
  // "March 3, 2026 to March 5" ends in 2026
  if (from.start.isCertain('year') && !to.start.isCertain('year')) return { start, end: readFrom(to, midnight(first)) };
  const end = readFromNow(to);
  // and "January 5 to January 7, 2026" starts then
  if (from.start.isCertain('day') && !from.start.isCertain('year') && to.start.isCertain('year') && /\b\d{4}\b/.test(to.text)) {
    return { start: readFrom(from, midnight(end.start.date(), -364)), end };
  }
  if (end.start.date() >= midnight(first)) return { start, end };
  // Said on 26 December, "Friday to December 28" started yesterday, and "December 30 to January 2" ends next year
  if (isWeekday(from.start)) return { start: readFrom(from, midnight(first, -7)), end };
  return { start, end: isFixed(to) ? end : readFrom(to, midnight(first)) };
}

/**
 * The dates an expression gives, as chrono.parse() finds them: the nearest ones, but a weekday is the next one, or the
 * one before with "last". For a period, its start.
 *
 * @param start - The start of the period that they end, from which to look for a weekday
 * @throws When the day and the month of one of them may be the other way round
 */
export function readEnglish(expression: string, now: Date, start?: PeriodStart): chrono.ParsedResult[] {
  const text = forChrono(expression);
  const sides = sidesOf(expression, now);
  if (!sides) return readDates(text, now, start);
  const begun = readPeriod(sides, now, true);
  const isNext = !sides.some(isFixed) && sides.some(({ start }) => isWeekday(start)) && isOver(begun.end, now);
  return [(isNext ? readPeriod(sides, now, false) : begun).start];
}

/**
 * The first and last days an expression gives, or null: the nearest ones or, once they are over, the next ones, except
 * with "last".
 *
 * @throws When the day and the month of one of them may be the other way round
 */
export function readEnglishDays(expression: string, now: Date): { start: Date; end: Date } | null {
  const text = forChrono(expression);
  const sides = sidesOf(expression, now);
  if (sides) {
    const begun = readPeriod(sides, now, true);
    const next = readPeriod(sides, now, false);
    const { start, end } = sides.some(isFixed) || !isOnItsWeekday(next.start) || !isOver(begun.end, now) ? begun : next;
    return { start: start.start.date(), end: end.start.date() };
  }

  const [nearest] = chrono.parse(text, now);
  // It does not wait for the end of the day, or of the period. Only this one reads the week of "one week from today".
  const [next] = chrono.parse(text, now, { forwardDate: true });
  if (!next) return null;
  const isNear = nearest && (LAST.test(text) || !isOnItsWeekday(next) || (nearest.text === next.text && !isOver(nearest, now)));
  const { start, end } = isNear ? nearest : next;
  return { start: start.date(), end: (end ?? start).date() };
}
