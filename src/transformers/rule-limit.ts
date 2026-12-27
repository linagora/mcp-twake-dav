/**
 * A limit to the search for the dates of a recurrence rule
 *
 * ical.js finds the next date of a rule by trying them all, one after the other. When the rule gives none, such as the
 * first Monday of a daily rule, it never stops, and the event blocks the server each time it is read. Importing this
 * module makes it stop with an error, wherever a rule is followed: the one of a series, or the one of a time zone.
 */

import ICAL from 'ical.js';

/** The dates of twenty years, hour by hour: ical.js tries them in about a second */
const MAX_TRIES = 200_000;
/** After the start of the rule */
const MAX_YEARS = 200;
/** Up to weeks, it counts the days of an INTERVAL one by one. In seconds, a week is 604 800 */
const MAX_INTERVAL = 1_000_000;

const tries = new WeakMap<ICAL.RecurIterator, number>();
const { iterator } = ICAL.Recur.prototype;
const { check_contracting_rules, increment_month, increment_year } = ICAL.RecurIterator.prototype;

ICAL.Recur.prototype.iterator = function (start: ICAL.Time): ICAL.RecurIterator {
  if (this.interval > MAX_INTERVAL) giveUp(this);
  return iterator.call(this, start);
};

/** What ical.js calls for each date it tries */
ICAL.RecurIterator.prototype.check_contracting_rules = function (): boolean {
  const count = (tries.get(this) ?? 0) + 1;
  if (count > MAX_TRIES || isTooFar(this)) giveUp(this.rule);
  tries.set(this, count);
  return check_contracting_rules.call(this);
};

/** What it calls for each month it tries, when it looks for the first one that has a fifth Monday */
ICAL.RecurIterator.prototype.increment_month = function (): void {
  if (isTooFar(this)) giveUp(this.rule);
  increment_month.call(this);
};

/** What it calls for each year it tries, when it looks for the first one that has a date */
ICAL.RecurIterator.prototype.increment_year = function (years: number): void {
  if (isTooFar(this)) giveUp(this.rule);
  increment_year.call(this, years);
};

/** A yearly rule that has given its first date may go on for centuries: the time zones of Outlook start in 1601 */
function isTooFar({ rule, dtstart, last, occurrence_number }: ICAL.RecurIterator): boolean {
  return last.year > dtstart.year + MAX_YEARS && (rule.freq !== 'YEARLY' || occurrence_number === 0);
}

function giveUp(rule: ICAL.Recur): never {
  throw new Error(`No date was found for the rule "${rule}", or too many of them. Please use another rule: for an existing event, ask the user to change it in the Twake Calendar web app.`);
}
