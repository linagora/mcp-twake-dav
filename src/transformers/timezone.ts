/**
 * Timezone utilities for iCalendar: registration for parsing, and the time zone a series is written in
 *
 * CRITICAL: VTIMEZONE components MUST be registered with ical.js BEFORE parsing events
 * to prevent DST-related time conversion errors (see 02-RESEARCH.md Pitfall 3).
 */

import ICAL from 'ical.js';
import type { Logger } from 'pino';

/** The time zones that files name without defining them, with the data of Node.js, or undefined if it has none */
const nodeTimezones = new Map<string, ICAL.Timezone | undefined>();

/**
 * Register all VTIMEZONE components from an iCalendar component
 *
 * Extracts VTIMEZONE subcomponents and registers them with ICAL.TimezoneService
 * so that event date/time parsing uses correct timezone data. Does the same for
 * the time zones that its events name and that it does not define.
 *
 * @param comp - Parsed iCalendar component (from ICAL.Component)
 * @param logger - Pino logger for debug output
 */
export function registerTimezones(comp: ICAL.Component, logger: Logger): void {
  registerUndefinedTimezones(comp);
  const vtimezones = comp.getAllSubcomponents('vtimezone');

  if (vtimezones.length === 0) {
    logger.debug('No VTIMEZONE components found in iCalendar data');
    return;
  }

  for (const vtz of vtimezones) {
    try {
      const timezone = new ICAL.Timezone(vtz);
      ICAL.TimezoneService.register(timezone);
    } catch (err) {
      // Log but don't throw - timezone registration failure shouldn't block event parsing
      logger.warn({ err, tzid: vtz.getFirstPropertyValue('tzid') }, 'Failed to register timezone');
    }
  }

  logger.debug({ count: vtimezones.length }, 'Registered VTIMEZONE components');
}

/** ical.js reads the times of a time zone that it does not know on the clock of this process: Node.js knows most names */
function registerUndefinedTimezones(comp: ICAL.Component): void {
  const defined = comp.getAllSubcomponents('vtimezone').map((vtz) => vtz.getFirstPropertyValue('tzid'));
  const properties = comp.getAllSubcomponents('vevent').flatMap((vevent) => vevent.getAllProperties());
  for (const tzid of new Set(properties.map((property) => property.getFirstParameter('tzid')))) {
    // ical.js knows UTC by its name
    if (!tzid || defined.includes(tzid) || ICAL.TimezoneService.get(tzid) === ICAL.Timezone.utcTimezone) continue;
    if (!nodeTimezones.has(tzid)) nodeTimezones.set(tzid, nodeTimezone(tzid));
    const timezone = nodeTimezones.get(tzid);
    if (timezone) ICAL.TimezoneService.register(timezone);
  }
}

/** A time zone with the data of Node.js, for the years of any event */
function nodeTimezone(tzid: string): ICAL.Timezone | undefined {
  try {
    return new ICAL.Timezone(buildVtimezone(tzid, 1970, new Date().getUTCFullYear() - 1970 + YEARS));
  } catch {
    // not an IANA name: "Romance Standard Time"
    return undefined;
  }
}

/**
 * The time zone to write a series in, with its VTIMEZONE added to the file unless it is there
 *
 * @param calendar - The VCALENDAR of the series
 * @param name - IANA name of the time zone of the user, the one of this process by default
 * @param since - When the series starts
 * @returns The time zone, or UTC when it is the one of the user or when this process does not know its own
 */
export function seriesTimezone(calendar: ICAL.Component, name: string | undefined, since: Date): ICAL.Timezone {
  const resolved = new Intl.DateTimeFormat('en', { timeZone: name || undefined }).resolvedOptions().timeZone;
  if (!resolved || resolved === 'UTC' || resolved === 'Etc/Unknown') return ICAL.Timezone.utcTimezone;
  // Node.js gives some names their former spelling
  const tzid = name && name.toLowerCase() !== resolved.toLowerCase() ? name : resolved;
  const defined = calendar.getTimeZoneByID(tzid);
  if (defined) return defined;

  // before the events, where clients write it
  const others = [...calendar.getAllSubcomponents()];
  calendar.removeAllSubcomponents();
  const vtimezone = calendar.addSubcomponent(buildVtimezone(tzid, since.getUTCFullYear() - 1));
  for (const other of others) calendar.addSubcomponent(other);
  return new ICAL.Timezone(vtimezone);
}

/**
 * The local time of an instant in a time zone, or on the clock of this process for a time that has none
 *
 * For some hours around a change of the clocks, convertToZone() gives a wrong one: ical.js looks for the offset of
 * the instant as if its time in UTC were the local time.
 */
export function timeInZone(at: Date, zone: ICAL.Timezone): ICAL.Time {
  if (zone === ICAL.Timezone.localTimezone) return ICAL.Time.fromJSDate(at);
  const shifted = (days: number, seconds = 0): ICAL.Time => {
    const time = ICAL.Time.fromJSDate(at, true);
    time.zone = zone;
    time.adjust(days, 0, 0, seconds);
    return time;
  };
  // The offsets of the day before and of the day after: the same one, but around a change of the clocks. The lower
  // one then tells the side, as ical.js never gives it to an hour that the clocks skip, but to one they show twice
  const [low, high] = [zone.utcOffset(shifted(-1)), zone.utcOffset(shifted(1))].sort((a, b) => a - b);
  const local = shifted(0, low);
  return zone.utcOffset(local) === low ? local : shifted(0, high);
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const WEEK_MINUTES = 7 * 24 * 60;
/** The days of the week fall on the same dates every 28 years: a yearly rule has then given all the dates it can */
const YEARS = 28;

/** A change of the clocks: the local time they show just before, kept as if it were in UTC, and their offsets ("+01:00") */
interface ClockChange {
  at: Date;
  from: string;
  to: string;
}

/**
 * The VTIMEZONE of an IANA time zone, which RFC 5545 wants for each TZID of a file. ical.js brings none: this one is
 * made from the time zone data of Node.js, for some years.
 */
function buildVtimezone(tzid: string, firstYear: number, years = YEARS): ICAL.Component {
  const vtimezone = new ICAL.Component('vtimezone');
  vtimezone.addPropertyWithValue('tzid', tzid);
  const observe = (from: string, to: string, start: ICAL.Time): ICAL.Component => {
    const observance = new ICAL.Component(offsetSeconds(to) > offsetSeconds(from) ? 'daylight' : 'standard');
    observance.addPropertyWithValue('dtstart', start);
    observance.addPropertyWithValue('tzoffsetfrom', ICAL.UtcOffset.fromString(from));
    observance.addPropertyWithValue('tzoffsetto', ICAL.UtcOffset.fromString(to));
    return vtimezone.addSubcomponent(observance);
  };

  const { offset, changes } = clockChanges(tzid, firstYear, years);
  const yearly = groupBy(changes, ({ at, from, to }) => [at.getUTCMonth(), at.getUTCDay(), +at % DAY_MS, from, to].join());
  const rules = yearly.flatMap((same) => yearlyRule(same, years) ?? []);
  if (changes.length > 0 && rules.length === yearly.length) {
    // from 1970 on, as clients write them
    yearly.forEach(([{ at, from, to }], i) =>
      observe(from, to, rules[i].iterator(localTime(new Date(+at % DAY_MS))).next()).addPropertyWithValue('rrule', rules[i]));
    return vtimezone;
  }

  // Clocks that never change, or that follow no yearly rule: their changes are then listed
  observe(offset, offset, localTime(new Date(0)));
  for (const same of groupBy(changes, ({ from, to }) => from + to)) {
    const observance = observe(same[0].from, same[0].to, localTime(same[0].at));
    // the first one as well: next to a list, ical.js does not count the start
    for (const { at } of same) observance.addPropertyWithValue('rdate', localTime(at));
  }
  return vtimezone;
}

/** The rule that gives changes of the same month, day of the week and time, once a year: "the last Sunday of March" */
function yearlyRule(changes: ClockChange[], years: number): ICAL.Recur | undefined {
  const { at } = changes[0];
  const isLast = changes.every((change) => new Date(+change.at + 7 * DAY_MS).getUTCMonth() !== at.getUTCMonth());
  const ranks = new Set(changes.map((change) => (isLast ? -1 : Math.ceil(change.at.getUTCDate() / 7))));
  if (changes.length !== years || ranks.size > 1) return undefined;
  return new ICAL.Recur({ freq: 'YEARLY', bymonth: [at.getUTCMonth() + 1], byday: [`${[...ranks][0]}${WEEKDAYS[at.getUTCDay()]}`] });
}

/** The changes of the clocks of a time zone during some years, and their offset at the start of the first one */
function clockChanges(timeZone: string, firstYear: number, years: number): { offset: string; changes: ClockChange[] } {
  const shown = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' });
  const offsetAt = (minute: number): string => shown.format(minute * MINUTE_MS).split('GMT')[1] || '+00:00';

  const changes: ClockChange[] = [];
  const [first, last] = [firstYear, firstYear + years].map((year) => Date.UTC(year, 0) / MINUTE_MS);
  for (let week = first; week < last; week += WEEK_MINUTES) {
    let before = week;
    let after = week + WEEK_MINUTES;
    const from = offsetAt(before);
    if (offsetAt(after) === from) continue;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (offsetAt(middle) === from) before = middle;
      else after = middle;
    }
    changes.push({ at: new Date(after * MINUTE_MS + offsetSeconds(from) * 1000), from, to: offsetAt(after) });
  }
  return { offset: offsetAt(first), changes };
}

const offsetSeconds = (offset: string): number => ICAL.UtcOffset.fromString(offset).toSeconds();

const localTime = (at: Date): ICAL.Time => ICAL.Time.fromJSDate(at, true).convertToZone(ICAL.Timezone.localTimezone);

function groupBy<T>(items: T[], keyOf: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return [...groups.values()];
}
