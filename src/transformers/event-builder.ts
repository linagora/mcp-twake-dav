/**
 * iCalendar event builder and updater
 *
 * buildICalString: Constructs valid iCalendar VEVENT from scratch (for create operations)
 * updateICalString: Parse-modify-serialize existing iCalendar (for update operations)
 *
 * CRITICAL: updateICalString uses parse-modify-serialize pattern to preserve ALL
 * unmodified properties (VALARM, X-props, ATTENDEE, etc.) - never builds from scratch.
 * This prevents silent data loss identified as #1 pitfall in v2 research.
 */

import ICAL from 'ical.js';
import { randomUUID } from 'node:crypto';
import type { CreateEventInput, UpdateEventInput } from '../types/dtos.js';
import { expandRecurringEvent, propertyLike, restoreUtc, slotOf } from './recurrence.js';
import { seriesTimezone, timeInZone } from './timezone.js';

/**
 * Build iCalendar string from CreateEventInput
 *
 * Generates a complete VCALENDAR with VEVENT containing all supplied properties.
 * Produces valid iCalendar output parseable by ICAL.parse().
 *
 * @param input - Event creation parameters
 * @returns Complete iCalendar string (VCALENDAR with VEVENT)
 */
export function buildICalString(input: CreateEventInput): string {
  // Create VCALENDAR container
  const vcalendar = new ICAL.Component('vcalendar');
  vcalendar.updatePropertyWithValue('version', '2.0');
  vcalendar.updatePropertyWithValue('prodid', '-//mcp-twake-dav//EN');

  // Create VEVENT component
  const vevent = new ICAL.Component('vevent');
  vcalendar.addSubcomponent(vevent);

  // Create ICAL.Event wrapper for convenient property setters
  const event = new ICAL.Event(vevent);

  // Set UID (unique identifier, UUID format)
  event.uid = randomUUID();

  // Set SUMMARY (title)
  event.summary = input.title;

  // Set DTSTAMP (creation timestamp)
  vevent.updatePropertyWithValue('dtstamp', ICAL.Time.now());

  // Set DTSTART and DTEND (start/end dates)
  if (input.allDay) {
    // ical.js automatically sets VALUE=DATE when isDate is true
    event.startDate = dayOf(input.start);
    event.endDate = dayOf(input.end);
  } else {
    // Regular events use DATE-TIME
    const startDate = typeof input.start === 'string'
      ? new Date(input.start)
      : input.start;
    const endDate = typeof input.end === 'string'
      ? new Date(input.end)
      : input.end;

    // In UTC, dates ending with 'Z' are universally understood. But a series repeats on the clock of its
    // time zone: in UTC, it would be at another time once the clocks change
    const zone = input.recurrence === undefined ? ICAL.Timezone.utcTimezone : seriesTimezone(vcalendar, input.timezone, startDate);
    event.startDate = timeInZone(startDate, zone);
    event.endDate = timeInZone(endDate, zone);
  }

  // Set optional properties
  if (input.description !== undefined) {
    event.description = input.description;
  }

  if (input.location !== undefined) {
    event.location = input.location;
  }

  // Set recurrence rule if provided
  if (input.recurrence !== undefined) {
    vevent.updatePropertyWithValue('rrule', ruleFrom(event.startDate, input.recurrence));
  }

  // Organizer + attendees (scheduling). The organizer is also listed as an
  // ACCEPTED attendee, as Twake/OpenPaaS and most clients expect.
  if (input.attendees && input.attendees.length > 0) {
    if (!input.organizer) {
      throw new Error('An organizer is required to invite attendees');
    }
    const organizer = new ICAL.Property('organizer');
    organizer.setValue(`mailto:${input.organizer.email}`);
    if (input.organizer.name) organizer.setParameter('cn', input.organizer.name);
    vevent.addProperty(organizer);

    const seen = new Set<string>();
    const addAttendee = (a: { email: string; name?: string }, partstat: string, rsvp: boolean) => {
      const key = a.email.trim().toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const prop = new ICAL.Property('attendee');
      prop.setValue(`mailto:${a.email.trim()}`);
      if (a.name) prop.setParameter('cn', a.name);
      prop.setParameter('cutype', 'INDIVIDUAL');
      prop.setParameter('role', 'REQ-PARTICIPANT');
      prop.setParameter('partstat', partstat);
      if (rsvp) prop.setParameter('rsvp', 'TRUE');
      vevent.addProperty(prop);
    };
    addAttendee(input.organizer, 'ACCEPTED', false);
    for (const a of input.attendees) addAttendee(a, 'NEEDS-ACTION', true);
  }

  return vcalendar.toString();
}

/**
 * The rule of a series that starts then
 *
 * @throws Error when the rule ends before, when one of its months does not have its day, or when the start is not one of
 *   its dates, as RFC 5545 leaves its occurrences undefined then
 */
function ruleFrom(start: ICAL.Time, recurrence: string): ICAL.Recur {
  const rrule = ICAL.Recur.fromString(recurrence);
  if (rrule.until && !start.isDate) rrule.until = untilInUtc(rrule.until, start.zone);
  if (rrule.until && rrule.until.compare(start) < 0) {
    throw new Error(`Could not repeat the event with ${recurrence}: it ends before the event starts, on ${start}. Please use a later UNTIL.`);
  }
  const missing = missingDay(rrule, start);
  if (missing) {
    throw new Error(`Could not repeat the event with ${recurrence}: there is no ${missing}. For the last day of a month, please use BYMONTHDAY=-1, with FREQ=YEARLY and one BYMONTH, or with FREQ=MONTHLY, and INTERVAL=3 for quarters.`);
  }
  const first = firstDate(rrule, start);
  if (first?.compare(start) !== 0) {
    throw new Error(`The event must start on a date of its recurrence: ${start} is not a date of ${recurrence}${first ? `. The next one is ${first}.` : ', and no date was found after it.'}`);
  }
  return rrule;
}

/** The first date of a rule from a day on, whatever its INTERVAL, which counts from the start of the series */
function firstDate(rrule: ICAL.Recur, from: ICAL.Time): ICAL.Time | undefined {
  const rule = rrule.clone();
  rule.interval = 1;
  rule.count = null;
  const dates = rule.iterator(from);
  // ical.js may give the first day even if the rule does not allow it
  return [dates.next()?.clone(), dates.next()?.clone()].find((date) => date && allows(rule, date));
}

/** A day a yearly rule gives to a month that does not have it: "31 in month 6", which ical.js takes for 1 July */
function missingDay(rrule: ICAL.Recur, start: ICAL.Time): string | undefined {
  const { BYMONTH = [start.month], BYMONTHDAY, BYDAY, BYYEARDAY } = rrule.parts;
  if (rrule.freq !== 'YEARLY') return undefined;
  const days: number[] = BYMONTHDAY ?? (BYDAY || BYYEARDAY ? [] : [start.day]);
  // ical.js leaves 29 February out of the other years, as it should, but only when the rule gives this date and no other
  const year = BYMONTHDAY?.length === 1 && BYMONTH.length === 1 ? 2028 : 2027;
  return BYMONTH.flatMap((month) => days.filter((day) => day > ICAL.Time.daysInMonth(month, year)).map((day) => `${day} in month ${month}${day === 29 ? ', except in leap years' : ''}`))[0];
}

/** Whether a date ical.js gives first passes what limits the rule: its months, its days, and its BYSETPOS among the days of the month */
function allows(rrule: ICAL.Recur, date: ICAL.Time): boolean {
  const iterator = rrule.iterator(date);
  iterator.last = date.clone();
  const { BYMONTH, BYSETPOS } = rrule.parts;
  if (!iterator.check_contracting_rules() || (BYMONTH && !BYMONTH.includes(date.month))) return false;
  if (!BYSETPOS) return true;

  const days = Array.from({ length: ICAL.Time.daysInMonth(date.month, date.year) }, (_, i) => i + 1)
    .filter((day) => iterator.is_day_in_byday(ICAL.Time.fromData({ year: date.year, month: date.month, day, isDate: true })));
  const place = days.indexOf(date.day);
  return BYSETPOS.includes(place + 1) || BYSETPOS.includes(place - days.length);
}

/**
 * The UNTIL of a series that has times, which RFC 5545 wants in UTC: a day alone is until its end, and a time without
 * a time zone is on the clock of the series
 */
function untilInUtc(until: ICAL.Time, zone: ICAL.Timezone): ICAL.Time {
  const local = until.clone();
  if (until.isDate) {
    local.isDate = false;
    local.adjust(0, 23, 59, 59);
  }
  if (until.zone === ICAL.Timezone.localTimezone) local.zone = zone;
  return local.convertToZone(ICAL.Timezone.utcTimezone);
}

/** A day in the DATE format, for whole days: the one an ISO 8601 string starts with, or the one a date is on for this process */
function dayOf(date: string | Date): ICAL.Time {
  if (typeof date === 'string') return ICAL.Time.fromDateString(date);
  return ICAL.Time.fromData({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), isDate: true });
}

/**
 * Set DTSTART/DTEND on an existing VEVENT without mixing time models.
 *
 * Keeps DATE values as DATE (all-day events); otherwise writes UTC and drops
 * any TZID parameter, so the result never depends on the MCP process timezone
 * nor carries a TZID that contradicts a 'Z' value.
 */
function setEventDate(vevent: ICAL.Component, name: 'dtstart' | 'dtend', date: Date): void {
  const prop = vevent.getFirstProperty(name);
  // An event ends at a DTEND or after a DURATION, never both (RFC 5545)
  if (name === 'dtend') vevent.removeAllProperties('duration');
  // Its start tells whether it is on whole days: it may have no DTEND
  const current = vevent.getFirstPropertyValue('dtstart') as ICAL.Time | null;
  let value: ICAL.Time;
  if (current && current.isDate) {
    value = dayOf(date);
  } else {
    value = ICAL.Time.fromJSDate(date, true);
  }
  if (prop) {
    prop.removeParameter('tzid');
    prop.setValue(value);
  } else {
    vevent.updatePropertyWithValue(name, value);
  }
}

/**
 * Update existing iCalendar string with new values
 *
 * Parse-modify-serialize pattern: parses existing iCalendar, modifies ONLY
 * specified properties, and re-serializes. This preserves ALL unmodified
 * properties including VALARM, X-properties, ATTENDEE with parameters, etc.
 *
 * Always increments SEQUENCE and refreshes DTSTAMP/LAST-MODIFIED.
 *
 * @param raw - Existing iCalendar string
 * @param changes - Properties to update (undefined fields are NOT modified)
 * @returns Updated iCalendar string
 */
export function updateICalString(raw: string, changes: UpdateEventInput): string {
  // Parse existing iCalendar
  const jCalData = ICAL.parse(raw);
  const comp = new ICAL.Component(jCalData);

  // Get VEVENT component
  const vevent = comp.getFirstSubcomponent('vevent');
  if (!vevent) {
    throw new Error('No VEVENT component found in iCalendar data');
  }

  applyChanges(vevent, changes);

  // Return serialized iCalendar (preserves ALL unmodified properties)
  return comp.toString();
}

/** Write the new values of a VEVENT, as a new version of it */
function applyChanges(vevent: ICAL.Component, changes: UpdateEventInput): void {
  // Update only specified properties (check !== undefined)
  if (changes.title !== undefined) {
    vevent.updatePropertyWithValue('summary', changes.title);
  }

  if (changes.start !== undefined) {
    const startDate = typeof changes.start === 'string'
      ? new Date(changes.start)
      : changes.start;
    setEventDate(vevent, 'dtstart', startDate);
  }

  if (changes.end !== undefined) {
    const endDate = typeof changes.end === 'string'
      ? new Date(changes.end)
      : changes.end;
    setEventDate(vevent, 'dtend', endDate);
  }

  if (changes.description !== undefined) {
    vevent.updatePropertyWithValue('description', changes.description);
  }

  if (changes.location !== undefined) {
    vevent.updatePropertyWithValue('location', changes.location);
  }

  if (changes.recurrence !== undefined) {
    const rrule = ICAL.Recur.fromString(changes.recurrence);
    vevent.updatePropertyWithValue('rrule', rrule);
  }

  markChanged(vevent);
}

/** Mark a VEVENT as a new version, which replaces the copies its attendees hold: fresh dates and the next SEQUENCE */
export function markChanged(vevent: ICAL.Component): void {
  // Always update DTSTAMP to current time, which RFC 5545 wants in UTC
  const now = ICAL.Time.fromJSDate(new Date(), true);
  vevent.updatePropertyWithValue('dtstamp', now);

  // Update LAST-MODIFIED if it exists
  const lastModProp = vevent.getFirstProperty('last-modified');
  if (lastModProp) {
    vevent.updatePropertyWithValue('last-modified', now);
  }

  // Increment SEQUENCE
  const sequenceProp = vevent.getFirstProperty('sequence');
  const currentSequence = sequenceProp
    ? parseInt(String(sequenceProp.getFirstValue()), 10)
    : 0;
  vevent.updatePropertyWithValue('sequence', currentSequence + 1);
}

/**
 * Convert natural language duration to iCalendar duration format
 *
 * Supports:
 * - "15m", "15 minutes" -> "-PT15M"
 * - "1h", "1 hour" -> "-PT1H"
 * - "30s", "30 seconds" -> "-PT30S"
 * - "1d", "1 day" -> "-P1D"
 * - "2w", "2 weeks" -> "-P2W"
 * - Already-formatted "-PT15M" or "PT30M" -> passthrough
 *
 * @param trigger - Natural language or iCalendar duration string
 * @returns iCalendar duration format (negative = before event)
 * @throws Error if format is not recognized
 */
export function parseTriggerDuration(trigger: string): string {
  // Empty string is invalid
  if (!trigger || trigger.trim() === '') {
    throw new Error('Invalid trigger duration: empty string');
  }

  // Passthrough if already in iCalendar format (starts with -P, P, or PT)
  if (/^-?P/i.test(trigger)) {
    return trigger;
  }

  // Match natural language format: number followed by unit
  const match = trigger.match(/^(\d+)\s*(s|sec|seconds?|m|min|minutes?|h|hours?|d|days?|w|weeks?)$/i);
  if (!match) {
    throw new Error(`Invalid trigger duration format: "${trigger}"`);
  }

  const value = match[1];
  const unit = match[2].toLowerCase();

  // Map unit to iCalendar designator and determine if time (PT) or date (P) prefix
  let designator: string;
  let isTime: boolean;

  if (unit === 's' || unit === 'sec' || unit === 'second' || unit === 'seconds') {
    designator = 'S';
    isTime = true;
  } else if (unit === 'm' || unit === 'min' || unit === 'minute' || unit === 'minutes') {
    designator = 'M';
    isTime = true;
  } else if (unit === 'h' || unit === 'hour' || unit === 'hours') {
    designator = 'H';
    isTime = true;
  } else if (unit === 'd' || unit === 'day' || unit === 'days') {
    designator = 'D';
    isTime = false;
  } else if (unit === 'w' || unit === 'week' || unit === 'weeks') {
    designator = 'W';
    isTime = false;
  } else {
    throw new Error(`Invalid trigger duration unit: "${unit}"`);
  }

  // Build iCalendar duration: negative (before event), with PT for time or P for date
  return isTime ? `-PT${value}${designator}` : `-P${value}${designator}`;
}

/**
 * Add a VALARM subcomponent to an existing iCalendar event
 *
 * Creates a VALARM with ACTION, TRIGGER, and DESCRIPTION properties.
 * Uses parse-modify-serialize pattern to preserve all existing event data.
 *
 * @param raw - Existing iCalendar string
 * @param trigger - Trigger duration (natural language like "15m" or iCalendar format "-PT15M")
 * @param action - Alarm action type (default: "DISPLAY")
 * @param description - Alarm description (default: "Reminder")
 * @returns Updated iCalendar string with VALARM added
 */
export function addAlarmToEvent(
  raw: string,
  trigger: string,
  action: string = 'DISPLAY',
  description: string = 'Reminder'
): string {
  // Parse existing iCalendar
  const jCalData = ICAL.parse(raw);
  const comp = new ICAL.Component(jCalData);

  // Get VEVENT component
  const vevent = comp.getFirstSubcomponent('vevent');
  if (!vevent) {
    throw new Error('No VEVENT component found in iCalendar data');
  }

  // Create VALARM subcomponent
  const valarm = new ICAL.Component('valarm');

  // Set ACTION (required)
  valarm.updatePropertyWithValue('action', action);

  // Set TRIGGER (required) - convert to iCalendar duration format
  const triggerDuration = parseTriggerDuration(trigger);
  const duration = ICAL.Duration.fromString(triggerDuration);
  valarm.updatePropertyWithValue('trigger', duration);

  // Set DESCRIPTION (recommended for DISPLAY action)
  valarm.updatePropertyWithValue('description', description);

  // Add VALARM to VEVENT
  vevent.addSubcomponent(valarm);

  // Return serialized iCalendar
  return comp.toString();
}

/**
 * Remove a specific VALARM from an event by 0-based index
 *
 * @param raw - Existing iCalendar string
 * @param index - 0-based index of the alarm to remove
 * @returns Updated iCalendar string with specified VALARM removed
 * @throws RangeError if index is out of bounds
 */
export function removeAlarmFromEvent(raw: string, index: number): string {
  // Parse existing iCalendar
  const jCalData = ICAL.parse(raw);
  const comp = new ICAL.Component(jCalData);

  // Get VEVENT component
  const vevent = comp.getFirstSubcomponent('vevent');
  if (!vevent) {
    throw new Error('No VEVENT component found in iCalendar data');
  }

  // Get all VALARM subcomponents
  const alarms = vevent.getAllSubcomponents('valarm');

  // Validate index bounds
  if (index < 0 || index >= alarms.length) {
    throw new RangeError(
      `Alarm index ${index} out of bounds (event has ${alarms.length} alarm(s))`
    );
  }

  // Remove the specified alarm
  vevent.removeSubcomponent(alarms[index]);

  // Return serialized iCalendar
  return comp.toString();
}

/**
 * Remove all VALARM subcomponents from an event
 *
 * @param raw - Existing iCalendar string
 * @returns Updated iCalendar string with all VALARMs removed
 */
export function removeAllAlarmsFromEvent(raw: string): string {
  // Parse existing iCalendar
  const jCalData = ICAL.parse(raw);
  const comp = new ICAL.Component(jCalData);

  // Get VEVENT component
  const vevent = comp.getFirstSubcomponent('vevent');
  if (!vevent) {
    throw new Error('No VEVENT component found in iCalendar data');
  }

  // Get all VALARM subcomponents and remove each
  const alarms = vevent.getAllSubcomponents('valarm');
  for (const alarm of alarms) {
    vevent.removeSubcomponent(alarm);
  }

  // Return serialized iCalendar
  return comp.toString();
}

/**
 * Exclude a single occurrence from a recurring event
 *
 * Adds an EXDATE to the master VEVENT, in the form of its DTSTART, and removes the
 * exception VEVENT of an occurrence that was changed alone. The master is then a new
 * version of the event (SEQUENCE, DTSTAMP).
 *
 * @param raw - Existing iCalendar string containing recurring master VEVENT
 * @param slot - The time the series gives the occurrence to exclude
 * @returns Updated iCalendar string without the occurrence
 */
export function addExdateToEvent(raw: string, slot: ICAL.Time): string {
  // Parse existing iCalendar
  const jCalData = ICAL.parse(raw);
  const comp = new ICAL.Component(jCalData);

  // Get master VEVENT component
  const vevent = comp.getFirstSubcomponent('vevent');
  if (!vevent) {
    throw new Error('No VEVENT component found in iCalendar data');
  }

  // The occurrence as it was changed alone, if it was
  for (const exception of exceptionsAt(comp, vevent, slot)) comp.removeSubcomponent(exception);

  // An exception may stand on a slot its series does not give: there is then nothing more to exclude
  const at = slot.toJSDate();
  const { occurrences: [given] } = expandRecurringEvent(vevent, { startDate: at, maxDate: at });
  if (given) vevent.addProperty(propertyLike(vevent.getFirstProperty('dtstart')!, 'exdate', given));
  markChanged(vevent);

  // Return serialized iCalendar
  return comp.toString();
}

/** The VEVENTs that replace the occurrence of a slot: none, unless it was changed alone */
function exceptionsAt(calendar: ICAL.Component, master: ICAL.Component, slot: ICAL.Time): ICAL.Component[] {
  return calendar.getAllSubcomponents('vevent')
    .filter((vevent) => vevent.hasProperty('recurrence-id') && slotOf(vevent, master).compare(slot) === 0);
}

/**
 * Change a single occurrence of a recurring event, in an exception VEVENT
 *
 * The exception carries the RECURRENCE-ID of the occurrence, in the same VCALENDAR as
 * the master. It is created, unless the occurrence was already changed alone: its
 * exception is then changed again.
 *
 * CRITICAL constraints on a new exception:
 * - Exception has RECURRENCE-ID matching master DTSTART format
 * - Exception is a copy of the master: same UID, attendees, alarms, status, X-props... (exceptions don't inherit)
 * - Exception has NO RRULE, RDATE, EXDATE (only master has these)
 * - RECURRENCE-ID value is ORIGINAL instance date, not rescheduled time
 *
 * @param raw - Existing iCalendar string containing master VEVENT
 * @param slot - The time the series gives the occurrence being modified
 * @param changes - Properties to apply to the exception: no recurrence, which only the master has
 * @param options - Optional settings (cloneAlarms: boolean, default true)
 * @returns iCalendar string with both master and exception VEVENTs
 */
export function createExceptionVevent(
  raw: string,
  slot: ICAL.Time,
  changes: Omit<UpdateEventInput, 'recurrence'>,
  options?: { cloneAlarms?: boolean }
): string {
  // Parse existing iCalendar
  const jCalData = ICAL.parse(raw);
  const comp = new ICAL.Component(jCalData);

  // Get master VEVENT component
  const masterVevent = comp.getFirstSubcomponent('vevent');
  if (!masterVevent) {
    throw new Error('No VEVENT component found in iCalendar data');
  }

  // An occurrence already changed alone is changed again. Of several for one slot, the last is the one the tools show
  const [changed, ...hidden] = exceptionsAt(comp, masterVevent, slot).reverse();
  for (const exception of hidden) comp.removeSubcomponent(exception);
  if (changed) restoreUtc(changed, masterVevent);

  const exceptionVevent = changed ?? comp.addSubcomponent(copyAtSlot(masterVevent, slot));
  if (!changed && options?.cloneAlarms === false) {
    exceptionVevent.removeAllSubcomponents('valarm');
  }

  applyChanges(exceptionVevent, changes);

  // Return serialized iCalendar (master + exception)
  return comp.toString();
}

/** A copy of the VEVENT of a series that stands for the occurrence of a slot alone, as the series gives it */
function copyAtSlot(master: ICAL.Component, slot: ICAL.Time): ICAL.Component {
  const copy = new ICAL.Component(structuredClone(master.toJSON()));
  for (const name of ['dtstart', 'dtend', 'rrule', 'rdate', 'exrule', 'exdate']) copy.removeAllProperties(name);
  const masterStart = master.getFirstProperty('dtstart')!;
  copy.addProperty(propertyLike(masterStart, 'recurrence-id', slot));
  copy.addProperty(propertyLike(masterStart, 'dtstart', slot));

  // It lasts exactly as long as the first one, whatever the clocks do meanwhile (RFC 5545, recurrence rules)
  const masterEnd = master.getFirstProperty('dtend');
  if (masterEnd) {
    const end = slot.convertToZone(ICAL.Timezone.utcTimezone);
    end.addDuration(new ICAL.Event(master).duration);
    copy.addProperty(propertyLike(masterEnd, 'dtend', end));
  }
  return copy;
}

/**
 * Update PARTSTAT parameter on an ATTENDEE property
 *
 * Finds the ATTENDEE matching the given email and updates their PARTSTAT.
 * Also updates DTSTAMP to reflect the modification timestamp.
 *
 * @param iCalString - Original iCalendar string
 * @param attendeeEmail - Email of the attendee to update
 * @param partstat - New participation status (ACCEPTED, DECLINED, TENTATIVE)
 * @returns Updated iCalendar string
 * @throws Error if no VEVENT found or attendee not found
 */
export function updateAttendeePartstat(
  iCalString: string,
  attendeeEmail: string,
  partstat: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE'
): string {
  // Parse iCalendar
  const jCalData = ICAL.parse(iCalString);
  const comp = new ICAL.Component(jCalData);
  const vevent = comp.getFirstSubcomponent('vevent');

  if (!vevent) {
    throw new Error('No VEVENT found in invitation');
  }

  // Find matching ATTENDEE property by email
  const attendeeProps = vevent.getAllProperties('attendee');
  let found = false;

  for (const prop of attendeeProps) {
    const value = prop.getFirstValue();
    if (typeof value === 'string') {
      const email = value.replace(/^mailto:/i, '').toLowerCase();
      if (email === attendeeEmail.toLowerCase()) {
        // Update PARTSTAT parameter
        prop.setParameter('partstat', partstat);
        found = true;
        break;
      }
    }
  }

  if (!found) {
    throw new Error(`Attendee ${attendeeEmail} not found in invitation`);
  }

  // Update DTSTAMP (modification timestamp per RFC 6638)
  vevent.updatePropertyWithValue('dtstamp', ICAL.Time.now());

  // Serialize back to iCalendar string
  return comp.toString();
}
