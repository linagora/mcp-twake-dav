/**
 * A whole series moved to other times
 *
 * A series repeats on the clock of its time zone, and names the occurrences that were deleted or changed alone by the
 * time it gives them. So all these times move together, and are counted as that clock shows them: when the clocks
 * change, the same shift there is not the same shift in UTC.
 */

import ICAL from 'ical.js';
import type { Logger } from 'pino';
import type { Approver } from '../../approval.js';
import { transformCalendarObject } from '../../transformers/event.js';
import { markChanged } from '../../transformers/event-builder.js';
import { hasRange, restoreUtc } from '../../transformers/recurrence.js';
import { seriesTimezone, timeInZone } from '../../transformers/timezone.js';
import type { EventDTO } from '../../types/dtos.js';
import { newTimes } from './occurrence.js';
import { inclusiveEnd } from './whole-days.js';

/** What a clock shows at a time, in milliseconds, counted as if it were in UTC: two times are then a shift apart */
const shown = ({ year, month, day, hour, minute, second }: ICAL.Time): number => Date.UTC(year, month - 1, day, hour, minute, second);

/** The clock of a time zone, or a calendar for a series on whole days: what it shows at a date, and when it shows it */
interface Clock {
  showAt(at: Date): number;
  timeOf(reading: number): ICAL.Time;
}

function clockOf(zone: ICAL.Timezone, isDate: boolean): Clock {
  return {
    showAt(at) {
      const time = timeInZone(at, zone);
      time.isDate = isDate;
      return shown(time);
    },
    timeOf(reading) {
      const time = ICAL.Time.fromJSDate(new Date(reading), true);
      time.zone = zone;
      time.isDate = isDate;
      return time;
    },
  };
}

/** The same rule, for a series that does not end */
function endless(rule: ICAL.Recur): ICAL.Recur {
  const copy = rule.clone();
  copy.count = null;
  copy.until = null;
  return copy;
}

/** The times a rule gives, as its clock shows them, up to the first one after a limit */
function timesOf(rule: ICAL.Recur, start: ICAL.Time, limit: number): number[] {
  const times: number[] = [];
  const iterator = rule.iterator(start);
  for (let next = iterator.next(); next; next = iterator.next()) {
    times.push(shown(next));
    if (shown(next) > limit) break;
  }
  return times;
}

/** The parts of a rule that may name the day or the time of its occurrences, and what they name at a time */
const NAMES: Record<string, (at: ICAL.Time) => string | number> = {
  BYMONTH: ({ month }) => month,
  BYMONTHDAY: ({ day }) => day,
  BYDAY: (at) => ICAL.Recur.numericDayToIcalDay(at.dayOfWeek()),
  BYHOUR: ({ hour }) => hour,
  BYMINUTE: ({ minute }) => minute,
  BYSECOND: ({ second }) => second,
  // the first of the Tuesdays: the day after is not always the first of the Wednesdays, so this place cannot be replaced
  BYSETPOS: ({ month, day }) => `${month}-${day}`,
};

/**
 * A rule whose occurrences move from a time to another: what it names of the first is replaced. None if it names
 * something else as well: every Tuesday and Thursday, the first Tuesday of the month.
 */
function moveRule(rule: ICAL.Recur, from: ICAL.Time, to: ICAL.Time): ICAL.Recur | undefined {
  const moved = rule.clone();
  for (const [part, nameOf] of Object.entries(NAMES)) {
    const names = rule.getComponent(part);
    if (names.length === 0 || nameOf(from) === nameOf(to)) continue;
    if (names.length > 1 || names[0] !== nameOf(from)) return undefined;
    moved.setComponent(part, [nameOf(to)]);
  }
  return moved;
}

/** A series given other times */
export interface MovedSeries {
  /** The series with these times: the one given, if it had them already */
  event: EventDTO;
  /** The time zone it repeats in from now on, if it was in UTC */
  timeZone?: string;
  /** The rule it repeats by from now on, if it changed */
  rule?: string;
}

/**
 * Move a series: one of its occurrences is given new times, and all the others move as it does. They last as long as
 * before, unless it is given another end.
 *
 * @param series - The event as findEventByUid gives it, with its raw iCalendar
 * @param start - The new start of the occurrence, if it changes
 * @param end - Its new end, if it changes
 * @param approver - Knows the time zone of the user
 * @returns The series, moved, or the problem to report
 */
export function moveSeries(series: EventDTO, start: Date | undefined, end: Date | undefined, approver: Approver, logger: Logger): MovedSeries | string {
  const calendar = new ICAL.Component(ICAL.parse(series._raw));
  const [master, ...exceptions] = calendar.getAllSubcomponents('vevent');
  if (master.getAllProperties('rrule').length > 1 || master.hasProperty('rdate') || hasRange(exceptions)) {
    return `"${series.summary}" is more than a rule: it has a second one, dates added to it, or a change that applies to an occurrence and all the later ones. ` +
      'This tool cannot move it. Ask the user to do it in the Twake Calendar web app.';
  }
  for (const exception of exceptions) restoreUtc(exception, master);
  const dtstart = master.getFirstPropertyValue('dtstart') as ICAL.Time;

  // 1. The clock to read the series on, and the one to write it on. A series in UTC, as versions up to 5.2.0 wrote them
  // all, moves when the clocks change: it gets the time zone of the user, which is added to its file
  const zone = dtstart.zone === ICAL.Timezone.utcTimezone ? seriesTimezone(calendar, approver.opts.timeZone, dtstart.toJSDate()) : dtstart.zone;
  const timeZone = zone === dtstart.zone ? undefined : zone.tzid;
  const tzid = timeZone ?? master.getFirstProperty('dtstart')!.getFirstParameter('tzid');
  const before = clockOf(dtstart.zone, dtstart.isDate);
  const after = clockOf(zone, dtstart.isDate);
  // a time without a time zone is on the clock of the series, and any time given for a whole day stands for that day
  const read = (time: ICAL.Time): number =>
    dtstart.isDate || [dtstart.zone, ICAL.Timezone.localTimezone].includes(time.zone) ? shown(time) : before.showAt(time.toJSDate());
  const write = (property: ICAL.Property, times: number[]): void => {
    if (property.isMultiValue) property.setValues(times.map(after.timeOf));
    else property.setValue(after.timeOf(times[0]));
    if (tzid) property.setParameter('tzid', tzid);
    else property.removeParameter('tzid');
  };
  const lengthOf = ({ startDate, endDate }: ICAL.Event): number => read(endDate) - read(startDate);

  // 2. Its occurrences. From here on, a number is a time that the clock of the series shows, or the length between two
  const rule = master.getFirstPropertyValue('rrule') as ICAL.Recur;
  const lasts = lengthOf(new ICAL.Event(master));
  // in UTC, versions up to 5.2.0 wrote starts that the rule does not give without meaning to
  const begin = timeZone ? endless(rule).iterator(dtstart).next() : dtstart;
  const first = shown(begin);
  // the start is an occurrence even if the rule does not give it: a Monday, then every Tuesday and Thursday (RFC 5545)
  const withStart = (times: number[]): number[] => (times[0] === first ? times : [first, ...times]);
  const until = rule.until ? read(rule.until) : Infinity;
  /** Whether a time of the endless rule is one of the series: the first always is */
  const isGiven = (time: number, i: number): boolean => i === 0 || (time <= until && i < (rule.count ?? Infinity));
  // some calendars write centuries later for a series without an end: too far to look for the last occurrence
  const last = rule.until && rule.until.year - dtstart.year < 100 ? withStart(timesOf(endless(rule), begin, until)).filter(isGiven).pop() : undefined;
  /** The occurrences that an EXDATE deletes, each by its time or by its day alone */
  const deletedBy = (exdate: ICAL.Property): number[] => (exdate.getValues() as ICAL.Time[])
    .map((time) => (time.isDate ? Date.UTC(time.year, time.month - 1, time.day, begin.hour, begin.minute, begin.second) : read(time)));
  // those that the file names: deleted, or changed alone
  const apart = [
    ...master.getAllProperties('exdate').flatMap(deletedBy),
    ...exceptions.map((exception) => read(new ICAL.Event(exception).recurrenceId)),
  ];

  // 3. The one that is given new times: the occurrence of that day for the user, or else the closest. `wanted` is its new
  // start or, for an end alone, which names an occurrence by its end, the start that goes with it
  const wanted = start ? before.showAt(start) : before.showAt(end!) - lasts;
  const latest = Math.max(wanted, last ?? first, ...apart);
  const ruled = timesOf(endless(rule), begin, latest);
  const times = withStart(ruled);
  const closest = times.filter(isGiven).sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted));
  const next = times.findIndex((time) => time > wanted);
  const around = closest.filter((time) => time === times[next - 1] || time === times[next]);
  const asked = approver.date(start ?? inclusiveEnd(end!, dtstart.isDate), dtstart.isDate);
  // a series may start earlier, but not when dates tell where it ends or which occurrences were changed: they would move too
  const isDated = Boolean(rule.until) || apart.length > 0;
  if (around.length === 0 || (start && isDated && wanted <= first - (times[1] - first))) {
    return `No occurrence of "${series.summary}" is near ${asked}. ` +
      `The closest: ${approver.date(before.timeOf(closest[0]).toJSDate(), dtstart.isDate)}. Call again with the new times of an occurrence: the others move as it does.`;
  }

  /** Whether an occurrence starts on the day or in the month asked, for the user, or ends there when an end alone is given */
  const isIn = (unit: 'day' | 'month', from: ICAL.Time, to: ICAL.Time): boolean =>
    [from.toJSDate(), ...(start ? [] : [inclusiveEnd(to.toJSDate(), to.isDate)])]
      .some((at) => approver.date(at, from.isDate).startsWith(asked.slice(0, unit === 'day' ? 10 : 7)));
  const closestIn = (unit: 'day' | 'month'): number | undefined => around.find((time) => isIn(unit, before.timeOf(time), before.timeOf(time + lasts)));
  const alone = exceptions.map((exception) => new ICAL.Event(exception)).find(({ startDate, endDate }) => isIn('day', startDate, endDate));
  if (alone && closestIn('day') === undefined) {
    return `The occurrence of "${series.summary}" on ${approver.date(alone.startDate.toJSDate(), alone.startDate.isDate)} was moved alone. ` +
      'Call again with the new times of another one: the whole series moves as it does.';
  }
  // before the second occurrence of a series to come, the user says when it starts
  const isStart = start && wanted < times[1] && before.timeOf(first).toJSDate() > new Date();
  // the months have no fixed length: a monthly series stays in each of them
  const inMonth = rule.freq === 'MONTHLY' ? closestIn('month') : undefined;
  const chosen = closestIn('day') ?? (isStart ? first : inMonth ?? around[0]);

  // 4. How far it moves: the others follow, if the rule can give them all at their new times
  const [startDate, endDate] = [chosen, chosen + lasts].map((time) => before.timeOf(time).toJSDate());
  const problem = newTimes({ startDate, endDate, allDay: dtstart.isDate }, start, end, approver);
  if (typeof problem === 'string') return problem;
  const newStart = after.showAt(start ?? startDate);
  const newLength = end ? after.showAt(end) - newStart : lasts;
  const shift = newStart - chosen;
  if (!timeZone && shift === 0 && newLength === lasts) return { event: series };

  const newRule = moveRule(rule, after.timeOf(chosen), after.timeOf(newStart));
  const newRuled = newRule ? timesOf(endless(newRule), after.timeOf(first + shift), latest + shift) : [];
  const known = [first, last ?? first, chosen, ...apart].filter((time) => ruled.includes(time));
  if (!newRule || !known.every((time) => newRuled.includes(time + shift))) {
    return `The rule of "${series.summary}" (${rule}) does not let all its occurrences move as this one. Ask the user to do it in the Twake Calendar web app.`;
  }

  // 5. The new times in the file: the series, its rule, the occurrences deleted, and those changed alone
  const moveEvent = (vevent: ICAL.Component, from: number): void => {
    const length = lengthOf(new ICAL.Event(vevent));
    const lengthened = length === lasts && newLength !== lasts;
    write(vevent.getFirstProperty('dtstart')!, [from]);
    // an event ends at a DTEND or after a DURATION, never both (RFC 5545)
    if (lengthened) vevent.removeAllProperties('duration');
    const dtend = vevent.getFirstProperty('dtend') ?? (lengthened && vevent.addProperty(new ICAL.Property('dtend')));
    if (dtend) write(dtend, [from + (lengthened ? newLength : length)]);
  };
  moveEvent(master, first + shift);
  if (last !== undefined) {
    // its last occurrence stays the last one, told in UTC when the series has a time zone (RFC 5545)
    const newLast = after.timeOf(last + shift);
    newRule.until = tzid ? ICAL.Time.fromJSDate(newLast.toJSDate(), true) : newLast;
  }
  master.getFirstProperty('rrule')!.setValue(newRule);
  for (const exdate of master.getAllProperties('exdate')) write(exdate, deletedBy(exdate).map((time) => time + shift));
  for (const exception of exceptions) {
    const { startDate, recurrenceId } = new ICAL.Event(exception);
    const slot = read(recurrenceId) + shift;
    // one that was given another time keeps it, and one that was given another length keeps that
    if (startDate.compare(recurrenceId) === 0) moveEvent(exception, slot);
    write(exception.getFirstProperty('recurrence-id')!, [slot]);
    markChanged(exception);
  }
  return {
    event: transformCalendarObject({ url: series.url, etag: series.etag, data: calendar.toString() }, logger)!,
    timeZone,
    rule: `${newRule}` === `${rule}` ? undefined : `${newRule}`,
  };
}
