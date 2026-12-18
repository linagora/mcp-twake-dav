/**
 * CalDAV calendar service with caching and retry
 *
 * Purpose: Implements requirements CAL-05 (list calendars) and CAL-06 (multi-calendar query)
 * by wrapping tsdav's calendar operations with CTag-based caching (INF-04) and retry logic.
 *
 * Returns raw DAVCalendarObject arrays -- transformation into EventDTOs happens in Phase 4.
 */

import type { Logger } from 'pino';
import { getCommandAuth } from './client.js';
import type { DAVCalendar, DAVCalendarObject } from 'tsdav';
import type { DAVClientType } from './client.js';
import type { Config } from '../config/schema.js';
import { CollectionCache } from './cache.js';
import { withRetry } from './retry.js';
import { discoverCalendars, discoverMainCalendarUrl, discoverSchedulingInbox } from './discovery.js';
import { CALENDAR_GROUPS, calendarKey, discoverCalendarAccess, isAllCalendars, isCalendarGroup, type CalendarAccess, type CalendarSharing } from './access.js';
import { randomUUID } from 'node:crypto';
import { ConflictError, DavHttpError, isDavUnsupported } from '../errors.js';
import { addReadWarning, hasPartialRead } from './dav-fetch.js';
import { transformCalendarObject } from '../transformers/event.js';
import { transformInvitation } from '../transformers/invitation.js';
import { updateAttendeePartstat } from '../transformers/event-builder.js';
import type { EventDTO, InvitationDTO } from '../types/dtos.js';

/**
 * ISO 8601 time range for server-side calendar filtering
 */
export interface TimeRange {
  /** Start time in ISO 8601 format (e.g., "2024-01-01T00:00:00Z") */
  start: string;
  /** End time in ISO 8601 format (e.g., "2024-12-31T23:59:59Z") */
  end: string;
}

/**
 * CalDAV calendar service with CTag-based caching
 *
 * Provides methods to:
 * - List all calendars for the authenticated user (CAL-05)
 * - Fetch events from a single calendar with optional time-range filtering
 * - Fetch events from ALL calendars (CAL-06 multi-calendar aggregation)
 *
 * CTag-based caching:
 * - Full fetches (no timeRange) are cached by calendar URL + CTag
 * - Time-range queries bypass cache (server filters differently)
 * - Uses tsdav's isCollectionDirty for server-side CTag comparison
 *
 * Retry logic:
 * - All tsdav calls wrapped in withRetry() for network resilience
 */
export class CalendarService {
  private readonly client: DAVClientType;
  private readonly logger: Logger;
  private readonly config: Config;
  private readonly objectCache: CollectionCache<DAVCalendarObject>;
  private calendars: DAVCalendar[] = [];
  private sharing = new Map<string, CalendarSharing>();
  /** the discovery in flight: two tools called at once wait for the same one, and see the same calendars and rights */
  private loading?: Promise<void>;
  private loaded = false;
  private schedulingInboxUrl: string | null | undefined = undefined;
  /** the search for the main calendar, done once (see mainCalendar) */
  private mainCalendarSearch?: Promise<DAVCalendar | undefined>;
  /** whether the last discovery failed to get the access rights, rather than the server publishing none */
  private rightsFailed = false;

  /**
   * Create a new CalendarService
   *
   * @param client - CalDAV client instance (defaultAccountType: 'caldav')
   * @param logger - Pino logger for info/debug/error messages
   * @param config - Validated configuration for auth header reconstruction
   */
  constructor(client: DAVClientType, logger: Logger, config: Config) {
    this.client = client;
    this.logger = logger;
    this.config = config;
    this.objectCache = new CollectionCache<DAVCalendarObject>(logger);
  }

  /**
   * Build authentication headers matching the configured auth method.
   *
   * Used to inject auth into standalone tsdav functions (e.g., freeBusyQuery)
   * that don't use the client's built-in auth.
   *
   * @returns Record with the appropriate authorization header
   */
  getAuthHeaders(): Record<string, string> {
    if (this.config.DAV_AUTH_METHOD === 'command') {
      // Shared mutable object, kept fresh by the client proxy (see caldav/client.ts)
      return getCommandAuth(this.config).headers;
    }
    if (this.config.DAV_AUTH_METHOD === 'bearer') {
      return { authorization: `Bearer ${this.config.DAV_TOKEN}` };
    }
    if (this.config.DAV_AUTH_METHOD === 'esntoken') {
      return { ESNToken: this.config.DAV_TOKEN! };
    }
    const basicToken = Buffer.from(
      `${this.config.DAV_USERNAME}:${this.config.DAV_PASSWORD}`
    ).toString('base64');
    return { authorization: `Basic ${basicToken}` };
  }

  /**
   * List all calendars for the authenticated user (CAL-05)
   *
   * Uses lazy initialization: discovers once, then returns cached list.
   * Call refreshCalendars() to force re-discovery.
   *
   * @returns Array of DAVCalendar objects with url, displayName, ctag, etc.
   * @throws Error if discovery fails after retries
   */
  async listCalendars(): Promise<DAVCalendar[]> {
    // Lazy initialization: discover once, calendars and their rights together
    if (!this.loaded) await this.load();
    this.logger.debug('Returning cached calendar list');
    return this.calendars;
  }

  /**
   * Discover the calendars and their access rights, once for every caller
   *
   * A tool call arriving while the first one runs waits for the same promise: it used to
   * see the calendars of a half-finished discovery, with no access rights at all.
   */
  private load(): Promise<void> {
    this.loading ??= (async () => {
      try {
        if (this.calendars.length === 0) {
          this.calendars = await withRetry(() => discoverCalendars(this.client, this.logger), this.logger);
        }
        // a server that does not publish the rights, or one that keeps failing, leaves them unknown
        this.rightsFailed = false;
        this.sharing = await withRetry(() => discoverCalendarAccess(this.client, this.calendars, this.logger), this.logger).catch((err) => {
          this.logger.warn({ err }, 'Calendar access rights not available, listing calendars without them');
          this.rightsFailed = true;
          return new Map<string, CalendarSharing>();
        });
        // an empty list is not kept: the next call discovers again, as before the rights. With DAV_CALENDARS=mine,
        // neither are rights that failed to come: every read would be refused until the server restarts.
        this.loaded = this.calendars.length > 0 && !(this.rightsFailed && this.ownCalendarsOnly);
        if (!this.loaded) this.loading = undefined;
      } catch (error) {
        // a failed discovery is tried again by the next call
        this.loading = undefined;
        throw error;
      }
    })();
    return this.loading;
  }

  /**
   * Force re-discovery of calendars (bypasses lazy cache)
   *
   * Use when calendar list may have changed on server.
   * Clears object cache since calendars may have been added/removed.
   *
   * @returns Array of DAVCalendar objects
   * @throws Error if discovery fails after retries
   */
  async refreshCalendars(): Promise<DAVCalendar[]> {
    this.logger.info('Refreshing calendar list');

    // Let a discovery already running finish: two of them writing at once would leave the
    // service with one calendar list and the rights of another
    await this.loading?.catch(() => undefined);

    // Re-discover calendars and their rights
    this.loaded = false;
    this.loading = undefined;
    this.calendars = [];
    this.sharing = new Map();
    await this.load();

    // Clear object cache since calendars may have changed
    this.objectCache.clear();

    return this.calendars;
  }

  /**
   * Access rights of a calendar, when the server tells them
   *
   * @param calendar - a calendar from listCalendars()
   * @returns its group and owner, or undefined on a server without ACL support
   */
  sharingOf(calendar: DAVCalendar): CalendarSharing | undefined {
    // the URL only: a name can be shared by two calendars, and would lend one the rights of the other
    return this.sharing.get(calendarKey(calendar.url));
  }

  /**
   * Whether one of the calendars has this display name (case-insensitive)
   *
   * A group name ("mine", "writable"…) only means a group when no calendar of the account
   * carries that name.
   */
  async hasCalendarNamed(name: string): Promise<boolean> {
    await this.listCalendars();
    return this.calendarsNamed(name).length > 0;
  }

  /** Whether the tools that read see only the user's own calendars (DAV_CALENDARS=mine) */
  get ownCalendarsOnly(): boolean {
    return this.config.DAV_CALENDARS === 'mine';
  }

  /**
   * The calendars a tool that reads may see: every calendar, or the user's own ones with DAV_CALENDARS=mine
   *
   * @throws Error if the discovery fails; with DAV_CALENDARS=mine, if the access rights of no calendar are known
   *   (see ownAmong)
   */
  async readableCalendars(): Promise<DAVCalendar[]> {
    const calendars = await this.listCalendars();
    return this.ownCalendarsOnly ? this.ownAmong(calendars) : calendars;
  }

  /**
   * The user's own calendars among these, for DAV_CALENDARS=mine: the ones list_calendars gives as theirs, which
   * they own and may write to. A calendar they own but may only read is not among them, as some servers name the
   * account as the owner of a calendar shared with it read-only; nor is a calendar whose rights are unknown.
   *
   * @throws Error if the access rights of no calendar are known: the server publishes none, or they could not be
   *   read just now, and the user's calendars cannot be told from the others
   */
  private ownAmong(calendars: DAVCalendar[]): DAVCalendar[] {
    if (this.calendars.every((calendar) => this.calendarAccess(calendar) === undefined)) {
      throw new Error(
        this.rightsFailed
          ? 'The access rights of the calendars could not be read just now, so yours cannot be told from the others (DAV_CALENDARS=mine).\n\nFix: Try again in a moment.'
          : 'This server does not publish the access rights of its calendars, so yours cannot be told from the others (DAV_CALENDARS=mine).\n\nFix: Set DAV_CALENDARS=all to read every calendar, the ones shared with you included.'
      );
    }
    return calendars.filter((calendar) => this.calendarAccess(calendar) === 'mine');
  }

  /**
   * Group of a calendar: "mine", shared "write", or "read" only
   *
   * @param calendar - a calendar from listCalendars()
   * @returns the group, or undefined when the server does not tell
   */
  calendarAccess(calendar: DAVCalendar): CalendarAccess | undefined {
    return this.sharingOf(calendar)?.access;
  }

  /**
   * Fetch events from the calendars of one or several access groups
   *
   * @param access - "mine", "write" (somebody else's calendar shared with write
   *   access) or "read" (shared read-only), alone or together
   * @param timeRange - Optional ISO 8601 time range for server-side filtering
   * @returns Flattened array of DAVCalendarObject from every calendar of the groups
   * @throws Error if no calendar is in these groups, or if a fetch fails
   */
  async fetchEventsByAccess(access: CalendarAccess | CalendarAccess[], timeRange?: TimeRange): Promise<DAVCalendarObject[]> {
    await this.listCalendars();

    const groups = Array.isArray(access) ? access : [access];
    if (this.ownCalendarsOnly) {
      if (groups.some((group) => group !== 'mine')) throw this.groupNotYours();
      // "mine" is every calendar a read may see
      return this.fetchAllEvents(timeRange);
    }
    const targets = this.calendars.filter((calendar) => {
      const own = this.calendarAccess(calendar);
      return own !== undefined && groups.includes(own);
    });
    if (targets.length === 0) throw this.noAccessCalendars(groups);

    const objects = await this.fetchEventsFrom(targets, timeRange);

    this.logger.info(
      { access: groups.join('+'), calendarCount: targets.length, totalObjects: objects.length },
      'Fetched events from the calendars of one access group'
    );

    return objects;
  }

  /**
   * Fetch calendar objects (events) from a single calendar
   *
   * CTag-based caching strategy:
   * - If timeRange provided: always fetch from server (cache stores unfiltered data)
   * - If no timeRange and CTag matches: return cached objects
   * - If no timeRange and cached entry exists: use isCollectionDirty for server check
   * - Otherwise: fetch from server and cache (if no timeRange)
   *
   * @param calendar - DAVCalendar object with url and optional ctag
   * @param timeRange - Optional ISO 8601 time range for server-side filtering
   * @returns Array of DAVCalendarObject with url, etag, and data fields
   * @throws Error if fetch fails after retries
   */
  async fetchEvents(calendar: DAVCalendar, timeRange?: TimeRange): Promise<DAVCalendarObject[]> {
    // Time-range queries bypass cache (server filters differently)
    if (timeRange) {
      this.logger.debug({ url: calendar.url }, 'Skipping cache for time-range query');

      const objects = await withRetry(
        () => this.client.fetchCalendarObjects({
          calendar,
          timeRange,
        }),
        this.logger
      );

      this.logger.info(
        { url: calendar.url, count: objects.length, timeRange },
        'Fetched calendar objects with time range'
      );

      return objects;
    }

    // Check if cached objects are fresh using CTag
    if (calendar.ctag && this.objectCache.isFresh(calendar.url, calendar.ctag)) {
      this.logger.debug({ url: calendar.url }, 'Using cached calendar objects (CTag match)');
      return this.objectCache.get(calendar.url)!.objects;
    }

    // If we have a cached entry, use isCollectionDirty for server-side CTag check
    const cached = this.objectCache.get(calendar.url);
    if (cached) {
      const { isDirty, newCtag } = await withRetry(
        () => this.client.isCollectionDirty({ collection: { ...calendar, ctag: cached.ctag } }),
        this.logger
      );

      if (!isDirty) {
        this.logger.debug({ url: calendar.url }, 'Calendar unchanged (CTag match via server check)');
        return cached.objects;
      }

      this.logger.info(
        { url: calendar.url, oldCtag: cached.ctag, newCtag },
        'Calendar changed, re-fetching'
      );
    }

    // Fetch from server
    const objects = await withRetry(
      () => this.client.fetchCalendarObjects({ calendar }),
      this.logger
    );

    // Cache the results (only for full fetches, not time-range queries)
    if (!hasPartialRead()) this.objectCache.set(calendar.url, calendar.ctag ?? '', objects);

    this.logger.info(
      { url: calendar.url, count: objects.length, cached: true },
      'Fetched calendar objects'
    );

    return objects;
  }

  /**
   * The error for a calendar name, or a group, that matches no calendar of the account
   *
   * @param name - what the caller asked for
   */
  private noCalendarFor(name: string): Error {
    if (!isCalendarGroup(name)) return this.notFound(name);
    return this.noAccessCalendars(CALENDAR_GROUPS[name.trim().toLowerCase()]);
  }

  /**
   * The calendars a name selects: all of them for "all" or nothing, the calendars of a group for a group name,
   * the one that carries the name otherwise
   */
  private calendarsFor(name: string | undefined): DAVCalendar[] {
    const wanted = name?.trim();
    if (!wanted || isAllCalendars(wanted)) return this.calendars;
    // a calendar that really carries the name keeps it, as in the query tools
    const named = this.calendarsNamed(wanted);
    if (named.length > 0 || !isCalendarGroup(wanted)) return named;
    const groups = CALENDAR_GROUPS[wanted.toLowerCase()];
    return this.calendars.filter((calendar) => {
      const access = this.calendarAccess(calendar);
      return access !== undefined && groups.includes(access);
    });
  }

  /** The calendars that carry this display name, whatever the case */
  private calendarsNamed(name: string): DAVCalendar[] {
    return this.calendars.filter((calendar) => String(calendar.displayName || '').toLowerCase() === name.trim().toLowerCase());
  }

  /**
   * The calendars a read of this name sees: those of calendarsFor, the user's own ones only with DAV_CALENDARS=mine,
   * where "mine" and "all" both mean all of them
   *
   * @throws Error when the name matches no calendar; with DAV_CALENDARS=mine, when the user's calendars cannot be
   *   told from the others (see ownAmong), or the name is a calendar that is not theirs, or a group that takes one in
   */
  private readableCalendarsFor(name: string | undefined): DAVCalendar[] {
    const wanted = name?.trim();
    if (!this.ownCalendarsOnly) {
      const targets = this.calendarsFor(wanted);
      if (wanted && targets.length === 0) throw this.noCalendarFor(wanted);
      return targets;
    }
    const own = this.ownAmong(this.calendars);
    if (!wanted || isAllCalendars(wanted)) return own;
    const named = this.calendarsNamed(wanted);
    // a group, unless a calendar carries its name (see calendarsFor)
    if (named.length === 0 && isCalendarGroup(wanted)) {
      if (CALENDAR_GROUPS[wanted.toLowerCase()].some((group) => group !== 'mine')) throw this.groupNotYours();
      return own;
    }
    if (named.length === 0) throw this.notFound(wanted);
    const yours = named.filter((calendar) => own.includes(calendar));
    if (yours.length === 0) throw this.notYours(wanted);
    return yours;
  }

  /**
   * The error for a group with no calendar in it, saying why rather than blaming the group
   *
   * @param groups - the access groups that were asked for
   */
  private noAccessCalendars(groups: CalendarAccess[]): Error {
    if (this.calendars.every((calendar) => this.calendarAccess(calendar) === undefined)) {
      return new Error('This calendar server does not publish the access rights of its calendars, so a group cannot be queried.\n\nFix: Use list_calendars, then name a calendar.');
    }
    const described = groups
      .map((group) => (group === 'mine' ? 'you as owner' : group === 'write' ? 'write access shared by somebody else' : 'read-only access'))
      .join(' or ');
    return new Error(`No calendar with ${described} was found.\n\nFix: Use list_calendars to see the calendars and their access.`);
  }

  /**
   * The error for a name that matches no calendar, saying why when it is a group of access rights
   *
   * Reading tools accept "mine", "writable", "shared-write" and "read-only"; writing into several
   * calendars at once has no meaning, so a write needs a calendar name.
   */
  private notFound(name: string): Error {
    if (isCalendarGroup(name)) {
      return new Error(
        `"${name}" is a group of calendars, not a calendar: name the calendar to use.\n\nFix: Use list_calendars to see the calendars and their access.`
      );
    }
    return new Error(`Calendar "${name}" not found.\n\nFix: Use list_calendars to see the available names.`);
  }

  /**
   * Fetch events from a single calendar identified by display name (case-insensitive)
   *
   * Looks up the calendar by displayName among all discovered calendars.
   *
   * @param name - Calendar display name to match (case-insensitive)
   * @param timeRange - Optional ISO 8601 time range for server-side filtering
   * @returns Array of DAVCalendarObject from the matched calendar
   * @throws Error if no calendar has this name
   */
  async fetchEventsByCalendarName(name: string, timeRange?: TimeRange): Promise<DAVCalendarObject[]> {
    const readable = await this.readableCalendars();
    // a name two calendars share reads the one a read may see
    const named = this.calendarsNamed(name);
    const match = named.find((cal) => readable.includes(cal));
    if (!match) {
      throw named.length > 0 ? this.notYours(name) : this.notFound(name);
    }
    return this.fetchEventsFrom([match], timeRange);
  }

  /** The error for a calendar the account sees but that is not among the user's own, with DAV_CALENDARS=mine */
  private notYours(name: string): Error {
    return new Error(
      `"${name}" is not among the calendars list_calendars gives as yours, and this server reads only those (DAV_CALENDARS=mine).\n\nFix: Use list_calendars to see them.`
    );
  }

  /** The error for a group other than "mine", with DAV_CALENDARS=mine */
  private groupNotYours(): Error {
    return new Error(
      'This group takes in calendars that list_calendars does not give as yours, and this server reads only those (DAV_CALENDARS=mine).\n\nFix: Leave the calendar out, or name one of yours: use list_calendars to see them.'
    );
  }

  /**
   * Fetch events from ALL calendars a read may see (CAL-06 multi-calendar aggregation): the user's own
   * ones only with DAV_CALENDARS=mine
   *
   * Fetches events from all calendars in parallel, then flattens results.
   * Each calendar uses its own CTag-based caching strategy.
   *
   * @param timeRange - Optional ISO 8601 time range for server-side filtering
   * @returns Flattened array of DAVCalendarObject from all calendars
   * @throws Error if any calendar fetch fails after retries
   */
  async fetchAllEvents(timeRange?: TimeRange): Promise<DAVCalendarObject[]> {
    const calendars = await this.readableCalendars();

    const flattened = await this.fetchEventsFrom(calendars, timeRange);

    this.logger.info(
      { calendarCount: calendars.length, totalObjects: flattened.length },
      'Fetched events from all calendars'
    );

    return flattened;
  }

  /**
   * Fetch events from these calendars in parallel. One without read rights must not
   * hide the others: it is named next to the result, and in the error if all refuse.
   */
  async fetchEventsFrom(calendars: DAVCalendar[], timeRange?: TimeRange): Promise<DAVCalendarObject[]> {
    const refused: string[] = [];
    const results = await Promise.all(
      calendars.map(async (cal) => {
        try {
          return await this.fetchEvents(cal, timeRange);
        } catch (err) {
          if (!(err instanceof DavHttpError) || err.status !== 403) throw err;
          refused.push(`"${String(cal.displayName || cal.url)}"`);
          return [];
        }
      })
    );
    if (refused.length === calendars.length && refused.length > 0) {
      throw new DavHttpError(403, null, `on the calendar ${refused.join(', ')}`);
    }
    for (const name of refused) {
      addReadWarning(`The calendar ${name} could not be read: this account has no read access to it (HTTP 403).`);
    }
    return results.flat();
  }

  /**
   * Create a new calendar event
   *
   * @param iCalString - Complete iCalendar string to create
   * @param calendarName - Optional calendar display name (case-insensitive); without it, the first calendar the account may write to (see resolveCreateTarget())
   * @param resolved - The calendar to write into, when the caller already resolved it (two calendars may share a name)
   * @returns Object with url and etag of the created event
   * @throws ConflictError if 412 response (event with this UID already exists)
   * @throws Error if calendar not found or creation fails
   */
  async createEvent(
    iCalString: string,
    calendarName?: string,
    resolved?: DAVCalendar
  ): Promise<{ url: string; etag: string | undefined }> {
    // a calendar already resolved by the caller: the one the user approved, whatever its name
    const targetCalendar = resolved ?? (await this.resolveCreateTarget(calendarName));

    // Generate filename
    const filename = `${randomUUID()}.ics`;

    // No retry: after a cut, the first write may have been applied and a second turns that into a failure.
    const response = await this.client.createCalendarObject({
      calendar: targetCalendar,
      iCalString,
      filename,
    });

    // Check response
    if (!response.ok) {
      if (response.status === 412) {
        throw new ConflictError(
          'event',
          'An event with this UID already exists. Use a different UID or update the existing event.'
        );
      }
      throw new Error(`Failed to create event: HTTP ${response.status}`);
    }

    // Extract etag from response headers
    const etag = response.headers?.get('etag') ?? undefined;

    // Invalidate cache for the calendar
    this.objectCache.invalidate(targetCalendar.url);

    // Build result URL
    const resultUrl = new URL(filename, targetCalendar.url).href;

    this.logger.info({ url: resultUrl, calendar: targetCalendar.url }, 'Created calendar event');

    return { url: resultUrl, etag };
  }

  /**
   * Update an existing calendar event
   *
   * @param url - Full URL of the event to update
   * @param iCalString - Updated iCalendar string
   * @param etag - Current ETag for optimistic concurrency control
   * @returns Object with new etag
   * @throws ConflictError if 412 response (event modified by another client)
   * @throws Error if update fails
   */
  async updateEvent(
    url: string,
    iCalString: string,
    etag: string
  ): Promise<{ etag: string | undefined }> {
    // No retry: see createEvent
    const response = await this.client.updateCalendarObject({
      calendarObject: {
        url,
        data: iCalString,
        etag,
      },
    });

    // Check response
    if (!response.ok) {
      if (response.status === 412) {
        throw new ConflictError('event');
      }
      throw new Error(`Failed to update event: HTTP ${response.status}`);
    }

    // Extract new etag from response headers
    const newEtag = response.headers?.get('etag') ?? undefined;

    // Invalidate cache for the collection
    const collectionUrl = url.substring(0, url.lastIndexOf('/') + 1);
    this.objectCache.invalidate(collectionUrl);

    this.logger.info({ url, collectionUrl }, 'Updated calendar event');

    return { etag: newEtag };
  }

  /**
   * Delete a calendar event
   *
   * @param url - Full URL of the event to delete
   * @param etag - Optional ETag for optimistic concurrency control (fetched if missing)
   * @throws ConflictError if 412 response (event modified by another client)
   * @throws Error if event not found or deletion fails
   */
  async deleteEvent(url: string, etag?: string): Promise<void> {
    let resolvedEtag = etag;

    // If etag is missing, fetch fresh etag
    if (!resolvedEtag) {
      this.logger.debug({ url }, 'ETag missing, fetching fresh ETag for delete');

      // Extract collection URL
      const collectionUrl = url.substring(0, url.lastIndexOf('/') + 1);

      // Fetch all objects in the collection
      const objects = await withRetry(
        () => this.client.fetchCalendarObjects({
          calendar: { url: collectionUrl } as DAVCalendar,
        }),
        this.logger
      );

      // Find the matching object
      const matchingObject = objects.find((obj) => obj.url === url);
      if (!matchingObject || !matchingObject.etag) {
        throw new Error('Cannot delete: event not found or ETag unavailable');
      }

      resolvedEtag = matchingObject.etag;
    }

    // No retry: see createEvent
    const response = await this.client.deleteCalendarObject({
      calendarObject: {
        url,
        etag: resolvedEtag!,
      },
    });

    // Check response
    if (!response.ok) {
      if (response.status === 412) {
        throw new ConflictError('event');
      }
      throw new Error(`Failed to delete event: HTTP ${response.status}`);
    }

    // Invalidate cache for the collection
    const collectionUrl = url.substring(0, url.lastIndexOf('/') + 1);
    this.objectCache.invalidate(collectionUrl);

    this.logger.info({ url, collectionUrl }, 'Deleted calendar event');
  }

  /**
   * The calendar a call targets: a name as it comes, "all" and no name as the configured default
   *
   * The model sends "all" on its own, so "all" follows DAV_DEFAULT_CALENDAR when one is set (issue #4);
   * without a default it means every calendar, which undefined stands for here.
   */
  resolveCalendarName(name?: string): string | undefined {
    const wanted = name?.trim() || undefined;
    if (wanted && !isAllCalendars(wanted)) return wanted;
    const configured = this.config.DAV_DEFAULT_CALENDAR?.trim() || undefined;
    return configured && !isAllCalendars(configured) ? configured : undefined;
  }

  /**
   * The user's main calendar, as the server names it (see discoverMainCalendarUrl). Asked once.
   *
   * @returns the calendar, or undefined when the server names none
   */
  mainCalendar(): Promise<DAVCalendar | undefined> {
    this.mainCalendarSearch ??= (async () => {
      const calendars = await this.listCalendars();
      const first = calendars[0];
      if (!first) return undefined;
      const named = await withRetry(() => discoverMainCalendarUrl(this.client, first.url, this.logger), this.logger);
      return named ? calendars.find((calendar) => calendarKey(calendar.url) === calendarKey(named)) : undefined;
    })().catch((err) => {
      // not kept, as a failed discovery is not (see load()): the next query asks again.
      // This one reads every calendar, as the queries did before the server was asked.
      this.mainCalendarSearch = undefined;
      this.logger.warn({ err }, 'The server did not say which calendar is the main one: this query reads every calendar');
      return undefined;
    });
    return this.mainCalendarSearch;
  }

  /**
   * The user's main calendar, when the server names one and a read may see it: with DAV_CALENDARS=mine, only when
   * it is one of the user's own calendars
   *
   * @throws Error with DAV_CALENDARS=mine, when the user's calendars cannot be told from the others (see ownAmong)
   */
  async readableMainCalendar(): Promise<DAVCalendar | undefined> {
    const main = await this.mainCalendar();
    if (!main || !this.ownCalendarsOnly) return main;
    const readable = await this.readableCalendars();
    return readable.find((calendar) => calendarKey(calendar.url) === calendarKey(main.url));
  }

  /**
   * Find an event by UID across all calendars or a specific calendar
   *
   * @param uid - The UID of the event to find
   * @param calendarName - Optional calendar display name to search in (case-insensitive)
   * @returns EventDTO with full data including _raw, etag, url, or null if not found
   */
  async findEventByUid(uid: string, calendarName?: string): Promise<EventDTO | null> {
    return this.findEventIn(uid, () => {
      const targets = this.calendarsFor(calendarName);
      if (calendarName && targets.length === 0) throw this.noCalendarFor(calendarName);
      return targets;
    });
  }

  /**
   * Find an event by UID for a tool that reads: in the calendars a read may see, the user's own ones only with
   * DAV_CALENDARS=mine
   *
   * @param uid - The UID of the event to find
   * @param calendarName - A calendar or a group; every calendar a read may see when absent or "all"
   * @returns EventDTO, or null if not found
   * @throws Error when the name matches no calendar, or one a read may not see (see readableCalendarsFor)
   */
  async findReadableEventByUid(uid: string, calendarName?: string): Promise<EventDTO | null> {
    return this.findEventIn(uid, () => this.readableCalendarsFor(calendarName));
  }

  /**
   * Find an event by UID in the calendars `select` gives once the calendars are listed
   */
  private async findEventIn(uid: string, select: () => DAVCalendar[]): Promise<EventDTO | null> {
    let targets: DAVCalendar[] | undefined;
    // 1. Server-side lookup: calendar-query with a UID prop-filter (RFC 4791 9.7.5).
    //    Some servers (e.g. OpenPaaS / Twake Calendar) do not return every object
    //    on an unfiltered full-collection query, so the client-side scan below
    //    can miss events that do exist.
    try {
      await this.listCalendars();
      targets = select();
      const filters = [
        {
          'comp-filter': {
            _attributes: { name: 'VCALENDAR' },
            'comp-filter': {
              _attributes: { name: 'VEVENT' },
              'prop-filter': {
                _attributes: { name: 'UID' },
                'text-match': { _attributes: { collation: 'i;octet' }, _text: uid },
              },
            },
          },
        },
      ];
      for (const calendar of targets) {
        const objects = await withRetry(
          () => this.client.fetchCalendarObjects({ calendar, filters } as any),
          this.logger
        );
        for (const obj of objects) {
          if (!obj.data) continue;
          const eventDTO = transformCalendarObject(obj, this.logger);
          if (eventDTO && eventDTO.uid === uid) {
            this.logger.debug({ uid, url: eventDTO.url }, 'Found event by UID (server-side filter)');
            return eventDTO;
          }
        }
      }
      // Every calendar answered the filter: the event is not there. Reading whole calendars
      // to make sure would cost tens of megabytes on the server for the same answer.
      if (targets.length > 0) return null;
    } catch (err) {
      if (isDavUnsupported(err)) {
        this.logger.warn({ err, uid }, 'Server-side UID lookup not supported, falling back to full scan');
      } else {
        throw err;
      }
    }

    // 2. Fallback: fetch raw calendar objects, from the same calendars as above (a group is not a calendar name)
    const rawObjects = await this.fetchEventsFrom(targets ?? select());

    // Transform and search for matching UID
    for (const obj of rawObjects) {
      const eventDTO = transformCalendarObject(obj, this.logger);
      if (eventDTO && eventDTO.uid === uid) {
        this.logger.debug({ uid, url: eventDTO.url }, 'Found event by UID');
        return eventDTO;
      }
    }

    this.logger.debug({ uid }, 'Event not found by UID');
    return null;
  }

  /**
   * The calendar create_event writes into: the named one, else the first the account may write to
   *
   * A server that publishes no access rights keeps the previous behaviour (the first calendar).
   *
   * @param calendarName - the calendar the user named, if any
   * @throws Error when the name matches no calendar, or when no calendar may be written to
   */
  async resolveCreateTarget(calendarName?: string): Promise<DAVCalendar> {
    await this.listCalendars();
    if (calendarName) {
      const match = this.calendars.find(
        (cal) => String(cal.displayName || '').toLowerCase() === calendarName.trim().toLowerCase()
      );
      if (!match) throw this.notFound(calendarName);
      return match;
    }

    // the user's own calendars, then the ones shared with write access, then the ones whose rights the
    // server did not give (one home may refuse while the others answer): only the last resort is an error
    const writable =
      this.calendars.find((calendar) => this.calendarAccess(calendar) === 'mine') ??
      this.calendars.find((calendar) => this.calendarAccess(calendar) === 'write') ??
      this.calendars.find((calendar) => this.calendarAccess(calendar) === undefined);
    if (writable) return writable;
    if (this.calendars.length === 0) {
      throw new Error('This account has no calendar to create an event in.\n\nFix: Create one in the Calendar web interface, then try again.');
    }
    // every calendar answered, and none allows a write: say it now, not after the approval
    throw new Error('No calendar you may write to was found, so an event cannot be created.\n\nFix: Use list_calendars to see the calendars and their access.');
  }

  /**
   * Get the scheduling inbox URL for the authenticated user
   *
   * Discovers the inbox URL via PROPFIND on principal and caches it for the session.
   * Returns null if the server doesn't support RFC 6638 scheduling extensions.
   *
   * @returns Scheduling inbox URL or null if not supported
   * @throws Error if principal URL is not available
   */
  async getSchedulingInboxUrl(): Promise<string | null> {
    // Return cached value if already discovered
    if (this.schedulingInboxUrl !== undefined) {
      this.logger.debug({ cached: true }, 'Returning cached scheduling inbox URL');
      return this.schedulingInboxUrl;
    }

    // Get principal URL from client account
    // tsdav stores this in client.account?.principalUrl after createAccount/login
    const principalUrl = (this.client as any).account?.principalUrl;
    if (!principalUrl) {
      this.logger.warn('Principal URL not available - cannot discover scheduling inbox');
      this.schedulingInboxUrl = null;
      return null;
    }

    // Discover inbox URL with retry
    this.schedulingInboxUrl = await withRetry(
      () => discoverSchedulingInbox(this.client, principalUrl, this.logger),
      this.logger
    );

    if (this.schedulingInboxUrl) {
      this.logger.info({ inboxUrl: this.schedulingInboxUrl }, 'Discovered scheduling inbox');
    } else {
      this.logger.info('Scheduling inbox not available (server may not support RFC 6638)');
    }

    return this.schedulingInboxUrl;
  }

  /** The address the server knows the user by in ATTENDEE (DAV_ORGANIZER_EMAIL, else DAV_USERNAME). */
  attendeeEmail(): string {
    const email = this.config.DAV_ORGANIZER_EMAIL || (this.config.DAV_USERNAME?.includes('@') ? this.config.DAV_USERNAME : '');
    if (!email) throw new Error('Your e-mail address is unknown: set DAV_ORGANIZER_EMAIL.');
    return email;
  }

  /**
   * Invitations still awaiting the user's answer: events of the user's calendars where the user is an
   * ATTENDEE with PARTSTAT=NEEDS-ACTION, matched by the server in a bounded range.
   *
   * The scheduling inbox is not used: it keeps every iTIP message ever received (hundreds on a busy
   * account, seconds of server work per query) while the calendar holds the current state, and
   * answering is changing the event in the calendar (RFC 6638 implicit scheduling sends the REPLY).
   *
   * @param timeRange - Range of the events (default: now to 30 days ahead)
   * @param calendarName - One calendar, "all", or the default calendar (DAV_DEFAULT_CALENDAR) when absent
   */
  async listPendingInvitations(timeRange?: TimeRange, calendarName?: string): Promise<InvitationDTO[]> {
    const email = this.attendeeEmail();
    const range = timeRange ?? { start: new Date().toISOString(), end: new Date(Date.now() + 30 * 86400000).toISOString() };
    await this.listCalendars();
    // "all" and no name mean the configured default calendar, when there is one
    const wanted = this.resolveCalendarName(calendarName);
    const targets = this.readableCalendarsFor(wanted);
    const icalTime = (iso: string) => `${new Date(iso).toISOString().slice(0, 19).replace(/[-:.]/g, '')}Z`;
    const filters = [
      {
        'comp-filter': {
          _attributes: { name: 'VCALENDAR' },
          'comp-filter': {
            _attributes: { name: 'VEVENT' },
            'time-range': { _attributes: { start: icalTime(range.start), end: icalTime(range.end) } },
            'prop-filter': {
              _attributes: { name: 'ATTENDEE' },
              'text-match': { _attributes: { collation: 'i;ascii-casemap' }, _text: `mailto:${email}` },
              'param-filter': {
                _attributes: { name: 'PARTSTAT' },
                'text-match': { _attributes: { collation: 'i;ascii-casemap' }, _text: 'NEEDS-ACTION' },
              },
            },
          },
        },
      },
    ];
    const byUid = new Map<string, InvitationDTO>();
    for (const calendar of targets) {
      const objects = await withRetry(() => this.client.fetchCalendarObjects({ calendar, filters } as any), this.logger);
      for (const obj of objects) {
        const invitation = transformInvitation({ href: obj.url, props: { getetag: obj.etag, calendarData: obj.data } }, email, this.logger);
        // The server matched the address and the status on any ATTENDEE; keep mine only
        if (invitation && invitation.userPartstat === 'NEEDS-ACTION' && invitation.isAttendee !== false && !byUid.has(invitation.uid)) {
          byUid.set(invitation.uid, invitation);
        }
      }
    }
    const invitations = [...byUid.values()].sort((a, b) => a.proposedStart.getTime() - b.proposedStart.getTime());
    this.logger.info({ count: invitations.length, calendars: targets.length }, 'Found pending invitations');
    return invitations;
  }

  /**
   * The invitation with this UID in the user's calendars (filtered by UID on the server), whatever the
   * user's current answer, or null when there is no such event or the user is not one of its attendees.
   */
  async findInvitation(uid: string, calendarName?: string): Promise<InvitationDTO | null> {
    const email = this.attendeeEmail();
    // "all", a name and a group read the same way as in list_invitations, default calendar included
    const event = await this.findEventByUid(uid, this.resolveCalendarName(calendarName));
    if (!event?._raw || !event.url) return null;
    const invitation = transformInvitation({ href: event.url, props: { getetag: event.etag, calendarData: event._raw } }, email, this.logger);
    return invitation && invitation.isAttendee ? invitation : null;
  }

  /**
   * Respond to a calendar invitation by updating PARTSTAT
   *
   * Uses RFC 6638 implicit scheduling: PUT the updated iCalendar to the
   * invitation URL and the server automatically sends iTIP REPLY to organizer.
   *
   * @param invitationUrl - URL of the invitation in scheduling inbox (from InvitationDTO.url)
   * @param etag - Current ETag for optimistic concurrency (from InvitationDTO.etag)
   * @param attendeeEmail - Email of the attendee (current user)
   * @param response - Participation response (ACCEPTED, DECLINED, TENTATIVE)
   * @param rawIcal - Raw iCalendar string (from InvitationDTO._raw)
   * @throws ConflictError if invitation was modified (412)
   * @throws Error on other failures
   */
  async respondToInvitation(
    invitationUrl: string,
    etag: string,
    attendeeEmail: string,
    response: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE',
    rawIcal: string
  ): Promise<void> {
    this.logger.debug(
      { url: invitationUrl, response, attendeeEmail },
      'Responding to invitation'
    );

    // Update PARTSTAT in iCalendar using helper function
    const updatedIcal = updateAttendeePartstat(rawIcal, attendeeEmail, response);

    // PUT to inbox URL with ETag for optimistic concurrency. No retry: see createEvent
    const httpResponse = await this.client.updateCalendarObject({
      calendarObject: {
        url: invitationUrl,
        data: updatedIcal,
        etag,
      },
    });

    // Check response status
    if (!httpResponse.ok) {
      if (httpResponse.status === 412) {
        throw new ConflictError('invitation');
      }
      throw new Error(`Failed to respond to invitation: HTTP ${httpResponse.status}`);
    }

    this.logger.info(
      { url: invitationUrl, response },
      'Successfully responded to invitation'
    );
  }
}
