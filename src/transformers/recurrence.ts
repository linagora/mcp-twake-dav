/**
 * Recurring event expansion utilities
 *
 * Expands iCalendar RRULE (recurrence rules) into individual occurrence dates.
 * Includes safety limits to prevent runaway expansion on unbounded rules.
 */

import ICAL from 'ical.js';
import './rule-limit.js';

/**
 * Options for recurring event expansion
 */
export interface RecurrenceOptions {
  /**
   * Maximum number of occurrences to generate
   * @default 100
   */
  maxOccurrences?: number;

  /**
   * Maximum date to expand to (occurrences after this are skipped)
   * @default 1 year from now
   */
  maxDate?: Date;

  /**
   * Minimum date to include (occurrences before this are skipped but don't count toward max)
   * @default undefined
   */
  startDate?: Date;
}

/**
 * Expand a recurring event into individual occurrence dates
 *
 * Uses ICAL.RecurExpansion to generate occurrence dates from RRULE.
 * Applies safety limits to prevent unbounded expansion (maxOccurrences, maxDate).
 *
 * IMPORTANT: RecurExpansion ALWAYS starts from DTSTART (ical.js limitation).
 * Cannot jump to middle of sequence - must iterate from beginning and filter.
 * startDate filter skips early occurrences but does NOT count them toward maxOccurrences.
 *
 * @param vevent - ICAL.Component for a VEVENT
 * @param options - Expansion options (maxOccurrences, maxDate, startDate)
 * @returns Array of occurrences, as ICAL.Time: the frame of the series is kept, which a JavaScript Date
 *   loses around a daylight-saving change (02:30 read back as 03:30)
 */
export function expandRecurringEvent(
  vevent: ICAL.Component,
  options?: RecurrenceOptions
): ICAL.Time[] {
  // Destructure options with defaults
  const maxOccurrences = options?.maxOccurrences ?? 100;
  const maxDate =
    options?.maxDate ?? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000); // 1 year from now
  const startDate = options?.startDate;

  // Get DTSTART property (required for recurrence expansion)
  const dtstart = vevent.getFirstPropertyValue('dtstart');
  if (!dtstart) {
    // No DTSTART - cannot expand, return empty array
    return [];
  }

  // Type assertion: ical.js types are incomplete, but dtstart should be ICAL.Time
  const dtstartTime = dtstart as ICAL.Time;

  // Create RecurExpansion instance
  // This iterates through occurrences starting from DTSTART
  const expand = new ICAL.RecurExpansion({
    component: vevent,
    dtstart: dtstartTime,
  });

  const occurrences: ICAL.Time[] = [];
  let count = 0;
  let next;

  // Iterate through occurrences until limits reached
  while ((next = expand.next()) && count < maxOccurrences) {
    const jsDate = next.toJSDate();

    // Stop if occurrence is beyond maxDate
    if (jsDate > maxDate) {
      break;
    }

    // Filter: skip occurrences before startDate (but don't count toward max)
    if (startDate && jsDate < startDate) {
      continue; // Skip but don't increment count
    }

    // Include this occurrence, as ical.js gives it
    occurrences.push(next);
    count++;
  }

  return occurrences;
}

/**
 * A time as a property of one occurrence, in the form its series gives its own: a date, a time in UTC, or a local
 * time with the same TZID. In another form than the DTSTART, an EXDATE or a RECURRENCE-ID names no occurrence, and
 * Twake Calendar's server may refuse it.
 *
 * @param model - The property of the series to follow: its DTSTART, or its DTEND for an end
 */
export function propertyLike(model: ICAL.Property, name: 'exdate' | 'recurrence-id' | 'dtstart' | 'dtend', time: ICAL.Time): ICAL.Property {
  const property = new ICAL.Property(name);
  const local = time.convertToZone((model.getFirstValue() as ICAL.Time).zone);
  // for some hours around a change of the clocks, ical.js gives a time in UTC the wrong local time: it then stays in UTC
  if (local.compare(time) !== 0) {
    property.setValue(time.convertToZone(ICAL.Timezone.utcTimezone));
    return property;
  }
  property.setValue(local);
  // from the property, not from the zone: ical.js reads a TZID the file does not define as a floating time
  const tzid = model.getFirstParameter('tzid');
  if (tzid) property.setParameter('tzid', tzid);
  return property;
}

/** The slot an exception replaces: its RECURRENCE-ID, on the clock of its series when it has no time zone */
export function slotOf(exception: ICAL.Component, master: ICAL.Component): ICAL.Time {
  const recurrenceId = exception.getFirstPropertyValue('recurrence-id') as ICAL.Time;
  if (hasZone(recurrenceId)) return recurrenceId;
  const start = master.getFirstPropertyValue('dtstart') as ICAL.Time;
  return recurrenceId.convertToZone(lacksUtc(exception, master) ? ICAL.Timezone.utcTimezone : start.zone);
}

/** Whether an exception stands for its occurrence and all the later ones (RANGE=THISANDFUTURE, RFC 5545) */
export function hasRange(exceptions: ICAL.Component[]): boolean {
  return exceptions.some((exception) => exception.getFirstProperty('recurrence-id')?.getFirstParameter('range'));
}

/** Give the times of an exception the time zone that versions 3.0 to 5.2.0 of this server left out */
export function restoreUtc(exception: ICAL.Component, master: ICAL.Component): void {
  if (!lacksUtc(exception, master)) return;
  const recurrenceId = propertyLike(master.getFirstProperty('dtstart')!, 'recurrence-id', slotOf(exception, master));
  exception.removeAllProperties('recurrence-id');
  exception.addProperty(recurrenceId);
  for (const name of ['dtstart', 'dtend']) {
    const property = exception.getFirstProperty(name);
    property?.setValue((property.getFirstValue() as ICAL.Time).convertToZone(ICAL.Timezone.utcTimezone));
  }
}

/**
 * Whether an exception is in UTC without saying so: in a series with a time zone, versions 3.0 to 5.2.0 of this
 * server wrote all its times without the "Z". Twake Calendar's server reads them in UTC, ical.js on the clock of
 * this process.
 */
function lacksUtc(exception: ICAL.Component, master: ICAL.Component): boolean {
  return hasZone(master.getFirstPropertyValue('dtstart') as ICAL.Time) && ['recurrence-id', 'dtstart', 'dtend'].every((name) => {
    const property = exception.getFirstProperty(name);
    if (!property) return true;
    const time = property.getFirstValue() as ICAL.Time;
    return !time.isDate && !hasZone(time) && !property.getFirstParameter('tzid');
  });
}

/** Whether ical.js knows the time zone of a time: not that of a date, nor one its file does not define */
function hasZone(time: ICAL.Time): boolean {
  return time.zone !== ICAL.Timezone.localTimezone;
}
