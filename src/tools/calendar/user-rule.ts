/**
 * The recurrence rule the user names for an event
 */

import ICAL from 'ical.js';

/**
 * The rule a text gives, as iCalendar writes it
 *
 * @throws Error when it is not a rule, or when ical.js, which lists the events of the user, would repeat it on other dates
 */
export function readRule(text: string, allDay: boolean): string {
  const parts = text.toUpperCase().replace(/\s/g, '').replace(/^RRULE:/, '').split(';').filter(Boolean)
    // "UNTIL=2027-01-16T23:59:59Z" is UNTIL=20270116T235959Z, and "BYHOUR=14,09" is BYHOUR=9,14
    .map((part) => (part.startsWith('UNTIL=') ? part.replace(/[-:]/g, '') : inOrder(part.replace(/\b0+(?=\d)/g, ''))));
  const problem = ruleProblem(parts, allDay);
  if (problem) {
    throw new Error(`Could not read the recurrence "${text}": ${problem}. Please use an RRULE, e.g. "FREQ=WEEKLY;BYDAY=MO", "FREQ=DAILY;COUNT=5" or "FREQ=DAILY;UNTIL=20270116".`);
  }
  return parts.join(';');
}

/** A part of a rule with its numbers in order: ical.js gives the times of a day in the order of the rule */
function inOrder(part: string): string {
  return part.replace(/(?<==)[\d,]+$/, (numbers) => numbers.split(',').sort((a, b) => Number(a) - Number(b)).join(','));
}

/** What prevents these parts from being a rule */
function ruleProblem(parts: string[], allDay: boolean): string | undefined {
  const unread = parts.filter((part) => !isRead(part));
  if (unread.length > 0) return `"${unread.join(';')}" is not understood`;

  const names = parts.map((part) => part.split('=')[0]);
  const twice = names.find((name, i) => names.indexOf(name) < i);
  if (twice) return `it has ${twice} twice`;

  const rule = ICAL.Recur.fromString(parts.join(';'));
  if (!rule.freq) return 'it has no FREQ';
  if (rule.count && rule.until) return 'it has both COUNT and UNTIL';
  if (allDay && parts.some((part) => /^UNTIL=\d+T|^BY(HOUR|MINUTE|SECOND)=|^FREQ=(HOUR|MINUTE|SECOND)LY/.test(part))) return 'whole days have no time';
  return repeatProblem(rule);
}

/** Whether ical.js reads a part of a rule: it then writes it back, but for the defaults */
function isRead(part: string): boolean {
  if (part === 'INTERVAL=1' || part === 'WKST=MO') return true;
  try {
    return !part.startsWith('COUNT=-') && ICAL.Recur.fromString(part).toString().split(';').includes(part);
  } catch {
    return false;
  }
}

/** What ical.js would repeat on other dates than RFC 5545 says */
function repeatProblem({ freq, interval, parts }: ICAL.Recur): string | undefined {
  const { BYMONTH = [], BYMONTHDAY = [], BYDAY = [], BYSETPOS = [], BYWEEKNO, BYHOUR = [], BYMINUTE = [], BYSECOND = [] } = parts;
  const [monthly, yearly] = [freq === 'MONTHLY', freq === 'YEARLY'];
  const inOneMonth = monthly || (yearly && BYMONTH.length === 1);
  const ranked = BYDAY.some((day: string) => /\d/.test(day));

  // Every week of the year
  if (BYWEEKNO) return 'BYWEEKNO is not supported';
  // "12TU" as "2TU", "2TU" as "TU" in a week, and other days than those of a BYMONTHDAY
  if (BYDAY.some((day: string) => /\d\d/.test(day)) || (ranked && (BYMONTHDAY.length || (!monthly && !yearly)))) return 'a number in BYDAY has one digit, and needs FREQ=MONTHLY or FREQ=YEARLY without BYMONTHDAY';
  // Once a year without BYMONTH. In a monthly rule, months that INTERVAL skips, dates twice in the first month, or one less than COUNT
  if ((yearly && BYMONTHDAY.length && !BYMONTH.length) || (monthly && BYMONTH.length)) return 'FREQ=MONTHLY is for every month, and FREQ=YEARLY with BYMONTH for some of them';
  // At the second time never in a yearly rule, and on the first of the month too in a monthly one. An hourly rule with BYHOUR, whatever its INTERVAL
  const hourInHourly = `BY${freq.slice(0, -2)}` in parts;
  if (hourInHourly || ((monthly || yearly) && [BYHOUR, BYMINUTE, BYSECOND].some((times) => times.length > 1))) return 'several times a day need FREQ=DAILY or FREQ=WEEKLY with BYHOUR, or an event for each';
  // The last day of January as the 28th when the rule is also for February, or from the second year on with INTERVAL, and other days with BYDAY
  if (BYMONTHDAY.some((day: number) => day < 0) && (BYDAY.length || !inOneMonth || (yearly && interval > 1))) return 'a negative BYMONTHDAY needs FREQ=MONTHLY, or FREQ=YEARLY with one month and no INTERVAL, and no BYDAY';
  // Each of the days, whatever their positions
  if (BYSETPOS.length && (!inOneMonth || !BYDAY.length || ranked || BYMONTHDAY.length)) return 'BYSETPOS needs days of the week in BYDAY, no BYMONTHDAY, and FREQ=MONTHLY or FREQ=YEARLY with one month';
  return undefined;
}
