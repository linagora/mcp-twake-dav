/**
 * A period that ends on a weekday, "Friday" or "vendredi": the first one from its start on
 */

/** Where a period starts and, if the user said it, how; or else whether it goes on now */
export interface PeriodStart {
  date: Date;
  expression?: string;
  goesOn?: boolean;
}

/** A weekday in English, for a pattern */
export const WEEKDAY = '(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|mon|tue|wed|thu(?:rs?)?|fri|sat|sun)\\b';

const LAST_WEEKDAY = new RegExp(`\\b(?:last|past|previous) ${WEEKDAY}|\\b(?:\\w+di|dimanche) (?:dernier|pass[eé])(?![a-zé])`, 'i');

/**
 * The first day on which a period can end: the day it starts on, or today when it goes on or when the user said a day that
 * is past. "last Monday" to "Friday" is the week of that Monday, even past.
 */
export function firstEndDay({ date, expression, goesOn }: PeriodStart, now: Date): Date {
  const isFromToday = goesOn || (expression !== undefined && date < now && !LAST_WEEKDAY.test(expression));
  const day = new Date(isFromToday ? now : date);
  day.setHours(0, 0, 0, 0);
  return day;
}
