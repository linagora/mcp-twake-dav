/**
 * CalDAV/CardDAV discovery service
 *
 * Purpose: Wrap tsdav's fetchCalendars and fetchAddressBooks methods with
 * logging and error handling for discovery phase.
 */

import type { Logger } from 'pino';
import type { DAVCalendar, DAVAddressBook } from 'tsdav';
import type { DAVClientType } from './client.js';

/**
 * Discover all calendars from the CalDAV server
 *
 * Executes PROPFIND on the CalDAV home URL to find calendar collections.
 *
 * @param client - CalDAV client instance
 * @param logger - Logger instance for info/debug/error messages
 * @returns Array of DAVCalendar objects
 * @throws Error if discovery fails
 */
export async function discoverCalendars(client: DAVClientType, logger: Logger): Promise<DAVCalendar[]> {
  try {
    const calendars = await client.fetchCalendars();

    logger.info({ count: calendars.length }, 'Discovered calendars');

    for (const cal of calendars) {
      logger.debug({ url: cal.url, displayName: cal.displayName }, 'Found calendar');
    }

    return calendars;
  } catch (err) {
    logger.error({ err }, 'Failed to discover calendars');
    throw err;
  }
}

/**
 * Discover all address books from the CardDAV server
 *
 * Executes PROPFIND on the CardDAV home URL to find addressbook collections.
 *
 * @param client - CardDAV client instance
 * @param logger - Logger instance for info/debug/error messages
 * @returns Array of DAVAddressBook objects
 * @throws Error if discovery fails
 */
export async function discoverAddressBooks(client: DAVClientType, logger: Logger): Promise<DAVAddressBook[]> {
  try {
    const addressBooks = await client.fetchAddressBooks();

    logger.info({ count: addressBooks.length }, 'Discovered address books');

    for (const ab of addressBooks) {
      logger.debug({ url: ab.url, displayName: ab.displayName }, 'Found address book');
    }

    return addressBooks;
  } catch (err) {
    logger.error({ err }, 'Failed to discover address books');
    throw err;
  }
}

/**
 * Discover the scheduling inbox URL from the principal
 *
 * Executes PROPFIND on the principal URL to find schedule-inbox-URL property.
 * Returns null if server doesn't support RFC 6638 scheduling extensions.
 *
 * @param client - CalDAV client instance
 * @param principalUrl - User's principal URL (e.g., "/principals/users/user@example.com/")
 * @param logger - Logger instance for info/debug/error messages
 * @returns Scheduling inbox URL or null if not supported
 * @throws any other failure of the PROPFIND, a cancelled call included, so that the caller can retry it
 */
export async function discoverSchedulingInbox(
  client: DAVClientType,
  principalUrl: string,
  logger: Logger
): Promise<string | null> {
  try {
    const inboxHref = await propertyHref(client, principalUrl, 'c:schedule-inbox-URL', 'scheduleInboxURL');

    if (!inboxHref) {
      logger.warn({ principalUrl }, 'Scheduling inbox not found (server may not support RFC 6638)');
      return null;
    }

    logger.debug({ principalUrl, inboxUrl: inboxHref }, 'Discovered scheduling inbox URL');
    return inboxHref;
  } catch (err: any) {
    // a principal the server does not know: not all servers support scheduling
    if (err?.status === 404 || err?.statusCode === 404) {
      logger.warn({ principalUrl }, 'Principal not found (404) - scheduling not supported');
      return null;
    }
    // any other failure is no answer rather than a "no": kept as null, a passing failure would last
    throw err;
  }
}

/**
 * Discover the user's main calendar, as the server names it: RFC 6638 schedule-default-calendar-URL
 *
 * Twake Calendar, SabreDAV and Nextcloud answer it on the principal, which any calendar of the user
 * gives (RFC 5397 current-user-principal). The RFC places it on the scheduling inbox, asked next.
 *
 * @param client - CalDAV client instance
 * @param calendarUrl - URL of one of the user's calendars
 * @param logger - Logger instance
 * @returns the href of the calendar the server names, or null when it names none
 * @throws whatever a PROPFIND throws, so that the caller can retry it
 */
export async function discoverMainCalendarUrl(
  client: DAVClientType,
  calendarUrl: string,
  logger: Logger
): Promise<string | null> {
  const defaultCalendarOn = (url: string) => propertyHref(client, url, 'c:schedule-default-calendar-URL', 'scheduleDefaultCalendarURL');
  const principal = await propertyHref(client, calendarUrl, 'd:current-user-principal', 'currentUserPrincipal');
  if (!principal) return null;
  const principalUrl = new URL(principal, calendarUrl).href;
  const named = await defaultCalendarOn(principalUrl);
  if (named) return named;
  const inbox = await discoverSchedulingInbox(client, principalUrl, logger);
  return inbox ? defaultCalendarOn(new URL(inbox, principalUrl).href) : null;
}

/**
 * The href that one property of a resource holds
 *
 * @param client - CalDAV client instance
 * @param url - URL of the resource
 * @param property - the property itself, which tsdav wraps in <propfind><prop>…</prop></propfind>
 * @param key - its name in tsdav's answer, which camelCases it: schedule-inbox-URL becomes scheduleInboxURL
 * @returns the href, or null when the server gives none
 */
async function propertyHref(client: DAVClientType, url: string, property: string, key: string): Promise<string | null> {
  const [answer] = await client.propfind({ url, depth: '0', props: { [property]: {} } });
  return (answer?.props?.[key] as { href?: string } | undefined)?.href ?? null;
}
