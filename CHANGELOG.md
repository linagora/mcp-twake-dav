# Changelog

All notable changes to mcp-twake-dav are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [5.3.0] - 2027-01-02

### Added

- In Claude Code, each action of a list given to `approve_batch` has its own yes or no: some can be refused, and the others approved.
- Agents are told to use `approve_batch` from three writes on, in the instructions of the server, in every write tool, and after three writes approved one by one.

### Changed

- Claude Code shows four lines of an approval request and hides the rest, such as the end of a description or the people invited. It now gets all of it, each line in a field already at yes. The other clients get the same request as before.
- The tools no longer tell the assistant to have you confirm, as the server asks you for an approval on the exact action: you answered twice, and an agent that ran while you were away stopped at the question. It still asks what the request cannot tell: one occurrence or the whole series, your answer to an invitation, how long before an event to remind you.
- `approve_batch` says once what every action shares, such as the calendar. An action too long to be read in a list no longer makes the whole list fail: it is left out, and asks on its own. A list that is full is cut, and the agent told to ask again for the rest.
- A list with an action that cannot be done is refused before the user is asked, with all the reasons at once, in the words of the tools.
- `approve_batch` answers the agent in English whatever `USER_LANGUAGE` is, as the other tools do.

## [5.2.7] - 2027-01-02

### Security

- A title, a name or a place stays on its line in an approval request, and a name that could pass for another address, or for several, is between quotes. They may come from someone else, in an invitation or a contact, who could add lines to the request, such as a second `Organizer:`.
- An approval request tells the characters that do not show or that turn the text around them, as `�`, and the long blanks that would push the rest of a text out of sight.

### Changed

- The new description of an event has its own label in the approval request of `update_event`, after the other changes, and the request says when it is empty.

## [5.2.6] - 2026-12-31

### Changed

- `create_event` no longer has the assistant ask who to invite, nor ask you to confirm: it invites only the people you name, and you still approve the exact event before it is created. An agent that runs while you are away stopped at the question, with nothing to approve.

## [5.2.5] - 2026-12-31

### Fixed

- With `DAV_TOKEN_COMMAND`, a token that the DAV server refuses before its end is replaced: the command runs again, once for all the requests refused with it, and each of them is sent once more. Every call failed with HTTP 401 until the end of the token, up to an hour with mcp-twake-ai, even when the command had another one. When it has none, its message is given, such as the one that says to sign in again.
- A time without an offset is read in `USER_TIMEZONE`, as the README says. It was read on the clock of the machine: for a user in Paris with a server in UTC, "2027-01-12T14:00" was 15:00. `create_event` and `update_event` wrote that time, after an approval that showed it, `check_availability` looked at the hour after the one asked, and the days of `get_todays_schedule`, `get_events_in_range` and `search_events` started and ended an hour late. An event whose file gives no time zone, or one that Node.js does not know, was shown an hour late too. Nothing changes when the machine is in the time zone of the user, or without `USER_TIMEZONE`.

## [5.2.4] - 2026-12-28

### Fixed

- An event whose file names a time zone without defining it is given at its time. It was read on the clock of the machine: 16:00 in `Asia/Bangkok` was 16:00 on a machine in Paris, where it is 10:00, and `check_availability` called that time free. Such a time zone now comes from the time zone data of Node.js, for events, series and their exceptions, and invitations. A file that defines its time zones is read as before, and so is a name that Node.js does not know, such as the Windows name "Romance Standard Time".
- The server connects to a calendar server that answers under another address than the one asked, as tsdav reports of cPanel: the connection failed with "cannot find homeUrl" (tsdav 2.5.3).

## [5.2.3] - 2026-12-28

### Fixed

- An event whose rule gives no date, such as the first Monday of a daily rule (`FREQ=DAILY;BYDAY=1MO`), no longer blocks the server. Any read that met it, a received invitation included, went on without end: the tools now give the other events, and say that the rule of this one could not be followed. The same goes for a rule that gives too many dates, such as one a second for years: the search stops after trying 200 000 dates, or 200 years after the start. A yearly rule without a date (`FREQ=YEARLY;BYMONTH=2;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=25`, the 25th working day of February) held the server for six seconds or more on each read, and its event was missing without a word.
- `create_event` writes the recurrence rule it is given, or refuses it before asking for approval. It left out what it did not understand: "RRULE:FREQ=DAILY;COUNT=3", with the name of the property, was written `FREQ=null;COUNT=3`, and an empty rule `FREQ=null`, so that `get_events_in_range` never listed the event; "UNTIL=2027-01-16" ended a series on 1 December 2026; and "FREQ=DAILY; COUNT=3", with a space, repeated without end. The approval showed the text received. A rule with its name, spaces, lower case, numbers out of order or a date with dashes is now understood, an empty one means an event that does not repeat, and the approval and the answer give the rule as understood. A rule with a part that is not understood or given twice, with both `COUNT` and `UNTIL`, or with a time for whole days, is refused with the reason.
- `create_event` refuses a series that does not start on a date of its rule, such as one on Mondays from a Tuesday, and gives the next date, if there is one. RFC 5545 leaves the occurrences of such a series undefined: the approval gave the Tuesday, where `get_events_in_range` listed Mondays alone. A rule that ends before the event starts is refused too.
- `create_event` refuses a rule that the tools would list on other dates than RFC 5545 gives. "FREQ=YEARLY;BYMONTH=3,6,9,12;BYMONTHDAY=31" was listed on 1 July, for want of a 31 June, "FREQ=YEARLY" from 29 February on 1 March in the other years, and "FREQ=YEARLY;BYMONTHDAY=12" once a year instead of every month. Also refused: `BYWEEKNO`; `BYMONTH` in a monthly rule, as it goes in a yearly one; several times a day in a monthly or a yearly rule, and `BYHOUR` in an hourly one; a number in `BYDAY` with two digits, with `BYMONTHDAY`, or in a rule that is neither monthly nor yearly; a negative `BYMONTHDAY` with `BYDAY`, or in a rule other than a monthly one or a yearly one with one month and no `INTERVAL`; and `BYSETPOS`, unless it picks among the days of the week of one month.
- A series is listed at its start even when its rule does not give it, as Twake Calendar lists it. When the rule gave no date, ended before the start or could not be read, the series was never listed; when it gave other days, the start could be missing. `check_availability` could then call its time free. The start counts in a `COUNT`: every Friday, three times, from a Wednesday is that Wednesday and two Fridays. When the rule cannot be followed, a warning names the series.
- `check_availability` no longer calls busy the time of an occurrence deleted from a series, when the series also leaves out, before it, a date that its rule does not give. This happens when a deletion is left over from before the series moved to another day of the week.
- A time as French writes it is read in an English date too: "tomorrow at 14h30" kept the present time, and "Tuesday at 14h30" became noon. It goes after "at", at the end of the date, or before a day, the end of a range or a time zone. Elsewhere nothing changes: "in 2h" and "now + 2h" are lengths, and "2h meeting tomorrow at 3pm" is at 15:00.
- "Friday at 10am", said on a Saturday, is on the next Friday for `create_event`, `update_event`, `check_availability` and `list_invitations`, which took the day before. "Saturday at 9am", said on that day at 16:00, is a week later, in `instanceDate` too, while "Saturday at 6pm" is today.
- `get_events_in_range` and `search_events` take "last Tuesday" for the one before, where they took the next one, and every calendar tool takes "previous Tuesday" for it too, where "previous" was left out.
- `get_events_in_range` and `search_events` list a day or a period that has begun: "Saturday", said on that day in the afternoon, was a week later, and "December 20 to January 5" or "December 28 at 9am", said on 28 December in the afternoon, a year later. "Tue, Dec 22" is in the year when that day is a Tuesday.
- A weekday that ends a period is the first one from its start on, or from today when the period starts on a past date, in English and in French: "January 5 at 9am" to "Friday at 6pm", said in December, was refused, as the end was read as a Friday of December. "last Monday" to "Friday" is the week of that Monday. `update_event`, given the end alone, looks for it from the start of the event, or from today while the event goes on.
- More of the ways to write a period in English give all its days. Of "between January 5 and January 7", "January 5–7", "3 January 9am to 5 January 5pm" and "Monday to Friday 9am to 5pm", `get_events_in_range` and `search_events` listed the first day alone; of "from the 5th to the 7th of January", the last one alone; and they left out the last day of "2026-12-27 09:00 to 2026-12-29 17:00". "last Monday to Friday" is the week of that Monday, where it was the next one, and "Friday to Friday" is a week, where it was one day.
- Hours stay on the day given with them. "Friday 9am to noon", "9am on Friday to 5pm" and "Friday until 5pm" are that Friday alone, where `get_events_in_range` and `search_events` listed several days, and "Friday 9am to 5pm on Sunday" goes on until that Sunday, where they listed the Friday alone. "noon to 2pm on Friday" and "between 2pm and 4pm on Tuesday" start on that day, where `create_event` took today, and "Tuesday between 2pm and 4pm" starts at 14:00, where it took noon.
- Of two times, the one without "am" or "pm" is in the half of the day that makes 12 hours at most: "Tuesday 11:30 to 1pm" started at 23:30, and "Tuesday 9 to noon" at noon. A time after a date is read too: "Dec 29-11am" was on 30 December at midnight, "January 5 - 7pm" at noon, and "January 5, 10 p.m." in 2010.
- A period that ends before it starts is refused by `list_invitations`, which answered that no invitation was pending, and by `get_events_in_range` and `search_events`, which asked the server for "28 to 2 January" as it is.

## [5.2.2] - 2026-12-26

### Fixed

- The calendar tools refuse a date in digits whose day and month may be the other way round, and ask for it as YYYY-MM-DD: "05/01/2027" is 5 January in most countries and 1 May in the United States. They took it for 1 May, and `create_event` wrote the event there. A date that has one reading, "13/01/2027" or "05/05/2027", is read as before, and so is one with a word in French around it, "le 05/01/2027", where the day comes first.
- An event on whole days is written on the days given, as the approval shows them. `create_event` read them in UTC: a day off on 12 January, given as midnight in Paris, went to 11 January while the approval said the 12th, and `update_event` read them on the clock of the machine. An end with a time, "2027-01-14T23:59", counts its day: the event stopped the day before, or had no day left when `update_event` ended it on its first one. The approval and the answer give the last day itself, where they gave the time or the day after. "Friday", said on a Saturday, is the next one, where it was the day before.
- `update_event` refuses an end that is not after the start of the event when it is given alone, where it wrote it. For whole days, the refusal says that the end is the day after the last one.

## [5.2.1] - 2026-12-26

### Fixed

- The calendar tools read dates and times in French: "demain", "mardi prochain à 10h", "le 6 janvier", "dans deux semaines", or "du 5 au 9 janvier" where a tool takes a period. They refused most of them and misread others without a word: `create_event` took "demain 14:30" for today and "5 janvier" for 5 January 2001, and `get_events_in_range` took "mardi 5 janvier à 10h" for a time 10 hours from now. An expression in French is now read whole or refused. English and ISO 8601 dates are read as before.
- `delete_event` and `update_event` act on the occurrence that `instanceDate` names. Of a weekly meeting at 10:00 in Paris, "2026-12-29" named another hour of that day: `delete_event` answered that the occurrence was deleted while it stayed in the agenda, and `update_event` added a second event next to the one to change. The date is now looked up among the occurrences the tools list, as the user reads them, and written in the form of the series. An occurrence already moved is found on its new date, and changed again in place or deleted whole. A date that names no occurrence is refused, with the closest ones, and so is a date that names several, with their times. A series that has a change over an occurrence and all the later ones (`RANGE=THISANDFUTURE`) is refused too: the tools cannot separate one from the others.
- An occurrence changed alone keeps the attendees, the organizer, the status and every other property of its series, which it lost, and its `SEQUENCE` is one more than the one of the series, where it went back to 0. Given a new start alone, it keeps its duration, where the change was refused if the first occurrence ended before; its new times are the ones given, where a series with a time zone shifted them; and whole days stay whole days.
- An occurrence that versions 3.0 to 5.2.0 changed alone, in a series with a time zone, is listed once and at its time. They wrote its times in UTC without the `Z`: on a machine in another time zone, it was listed at another hour, next to the occurrence it replaces. Of several changes they left for one occurrence, the last one counts. Changed again, its times get the `TZID` of the series or the `Z` they lacked. When another client left the time zone out of the `RECURRENCE-ID` alone, it is read on the clock of the series.
- An occurrence of a series of meetings that was changed into a whole day is listed as one, where it was listed from midnight to midnight; the same goes for a whole day changed into a meeting.
- `create_event` writes a repeating event in the time zone of the user (`USER_TIMEZONE`, or the one of the machine), as Twake Calendar does, where it wrote it in UTC: a weekly meeting at 10:00 in Paris moved to 11:00 when the clocks changed, and one on Mondays at 8:00 in Tokyo was listed on Tuesdays. Its `UNTIL` is written in UTC, as RFC 5545 requires; given as a day, it includes that day, where the last occurrence was lost.
- `update_event` moves a whole series on the clock of its time zone, where it wrote it in UTC: a weekly meeting in Paris moved to 11:00 went to 12:00 when the clocks changed. The new times are those of the occurrence closest to them, and the others move as it does, where the series started there: given the date of a later occurrence, the ones before it were gone. The occurrences deleted stay deleted, where they came back; one moved alone keeps its time, where it was listed twice; and the series ends with the same occurrence as before, which its `UNTIL` could leave out. Given another day, the rule follows (`BYDAY`, `BYMONTHDAY`), where the series stayed on its day. A series that cannot move as a whole is refused, with the reason: one on Tuesdays and Thursdays given another day, or one with dates added to its rule (`RDATE`).
- A series written in UTC, as versions up to 5.2.0 created them all, gets the time zone of the user along with its new times, and the approval says so. Left as it is, it still moves when the clocks change.
- The answer of `update_event` gives the new times as its approval does, "2026-12-29 14:00", where it gave them in the format of the machine.
- `update_event` replaces the `DURATION` of an event by its new end, where it wrote both, which RFC 5545 forbids, and writes the new end of whole days as a day when they had none, where it wrote a time.
- `update_event` writes `DTSTAMP` and `LAST-MODIFIED` in UTC, as RFC 5545 requires, and `delete_event` renews them, with `SEQUENCE`, when it removes an occurrence, as for any other change.

## [5.2.0] - 2026-12-18

### Added

- `get_event` gives one event whole by its UID: its whole description, every attendee, its organizer, categories, link and the rule it repeats by. It finds the event with the server-side UID query that `update_event` uses, in every calendar the tools that read may see (the user's own with `DAV_CALENDARS=mine`), or in the calendar or group named.

### Changed

- `get_todays_schedule`, `get_events_in_range`, `get_next_event` and `search_events` show the organizer of each event, the rule a series repeats by on each of its occurrences, its categories and its link: the `URL` property, often where to register. A changed occurrence of a series shows its own, where it gives them.
- The same tools show the description of each event, which `search_events` searched but never showed, cut after 500 characters with how many remain (an emoji counts as one): `get_event` gives it whole. The descriptions add 50 000 characters at most to a page of 100 events.

## [5.1.0] - 2026-12-13

### Added

- `DAV_CALENDARS=mine` keeps the tools that read to the user's own calendars, the ones `list_calendars` puts under *My calendars*: owned and writable, so neither a calendar the user owns but may only read nor one whose rights are unknown. `list_calendars` lists them alone; `get_todays_schedule`, `get_events_in_range`, `get_next_event`, `search_events`, `check_availability` and `list_invitations` read nothing else, and refuse another calendar, or a group that takes one in (`writable`, `shared-write`, `read-only`), with an error that says why. Where a query without a calendar read every calendar (`DAV_DEFAULT_CALENDAR=all`, a server that names no main calendar, or a main calendar that is not the user's), it reads all the user's calendars, as the group `mine` does. `DAV_DEFAULT_CALENDAR=writable`, `shared-write` or `read-only` stops the server at start. A server that publishes no access rights cannot tell the user's calendars from the others: every read is refused there; rights that fail to come are asked for again at the next read. The tools that write are unchanged. The descriptions of the tools that read no longer mention the groups: the 21 tool definitions take 24.6 KB instead of 26.6, and those of the seven tools that read 8.9 KB instead of 10.9. The default, `all`, changes nothing, the tool definitions included.

## [5.0.0] - 2026-12-12

### Changed

- **Breaking**: without `DAV_DEFAULT_CALENDAR`, the query tools (`get_todays_schedule`, `get_events_in_range`, `get_next_event`, `search_events`, `check_availability`) read the user's main calendar, as the server names it, rather than every calendar the account sees: a colleague's meeting in a calendar shared with the user no longer lands in their agenda. The calendar is RFC 6638 `schedule-default-calendar-URL`, asked once on the principal, where Twake Calendar, Nextcloud and other SabreDAV servers answer it, then on the scheduling inbox, where the RFC puts it. `calendar: "all"` reads that calendar too, as it already followed a configured default; the other calendars stay a name or a group away (`"mine"`, `"writable"`, `"read-only"`), and the description of the `calendar` parameter says so. A server that names no calendar keeps every calendar; one that fails to answer gets every calendar for that query, and the next query asks again. To keep every calendar by default, set `DAV_DEFAULT_CALENDAR=all`: the query tools used to take it as no default at all, the tools that write still do.
- `mcp-twake-dav setup` offers *(Main calendar)* first, which leaves `DAV_DEFAULT_CALENDAR` unset, and *(All)* now writes `DAV_DEFAULT_CALENDAR=all`, as an unset default no longer reads every calendar.

## [4.3.0] - 2026-11-20

### Changed

- The four tools that find an event by UID (`update_event`, `delete_event`, `add_alarm`, `remove_alarm`) read `calendar: "all"` as the default calendar when one is set: in 4.2.1 they searched every calendar.
- Two invitation tools now follow `DAV_DEFAULT_CALENDAR` as the reading tools already did: `list_invitations(calendar: "all")` searched every calendar in 4.2.1, and `respond_to_invitation` without a calendar did too. Both read the default calendar when one is set, and every calendar otherwise.

### Added
- `approve_batch` lets an agent have a series of writes approved at once: one approval for the exact list, then each matching call (with `batchId`) runs without a question, once, within 15 minutes; anything else, or anything changed since, asks as usual.
- `mcp-twake-dav call <tool>` and `mcp-twake-dav tools` call the server's tools from a terminal or a script, with `--arg key=value` or `--json`, the result on stdout and an exit code per outcome. A write typed in a terminal is approved without a question (`--i` asks first); started by an agent it is refused; without a terminal it needs `--yes --as <name>` for a name allowed with `mcp-twake-dav allow-unattended <name>`.
- `list_calendars` groups the calendars by access rights, read from `DAV:current-user-privilege-set`, `DAV:owner` (RFC 3744) and `DAV:share-access` (the CalDAV sharing extension, which SabreDAV publishes): the calendars the user owns, those shared with write access, and those shared read-only. A subscription to a colleague's calendar is never counted as the user's own, though Twake Calendar names the subscriber as its owner: it goes with the calendars shared with write access, or read-only. `get_todays_schedule`, `get_events_in_range`, `get_next_event`, `search_events` and `check_availability` accept `calendar: "mine"`, `"writable"`, `"shared-write"` or `"read-only"` to query one group, so the meetings of colleagues' calendars no longer land in the user's agenda. A group also works as `DAV_DEFAULT_CALENDAR`; `create_event` without a calendar name writes into the first calendar the account may write to — its own before the ones shared with write access — and names it in the approval, where it used to take the first calendar the server listed; the tools that find an event by UID (`update_event`, `delete_event`, `add_alarm`, `remove_alarm`) and `list_invitations` search the calendars of the group, while `create_event` asks for a calendar name; every tool reads `"all"` the same way — the default calendar when one is set, every calendar otherwise, whatever the case — and `respond_to_invitation` follows the default calendar as `list_invitations` does; and a default of `all` now means no default at all.

### Fixed
- `discoverSchedulingInbox()` sent a malformed PROPFIND — the property was nested under a `propfind` key, which tsdav turns into a property *named* propfind — so the scheduling inbox was never found, on any server, and every call warned that the server does not support scheduling.
- An occurrence at 02:30 on the day the clocks change was never matched with its exception, so a cancelled one stayed listed and a moved one kept its old time: `expandRecurringEvent()` now returns the `ICAL.Time` of ical.js, whose frame survives the change, instead of a `Date` read back an hour later.
- An occurrence moved or cancelled through a `RECURRENCE-ID` that carries a `TZID`, the way Twake Calendar and most clients write them, was reported at its original slot: `get_todays_schedule`, `get_events_in_range`, `get_next_event` and `search_events` listed appointments that had been moved or deleted, and `check_availability` counted them as busy. The same held for an all-day series, whose `RECURRENCE-ID` is a date. Exceptions are now matched in the series' own time frame, whatever the timezone of the machine running the server.
- An occurrence moved to another day was missing from that day: the series gives it its original slot, so the expansion of the new day never generated it and the exception holding it was never read. The day it was moved to lists it, and `check_availability` counts it as busy there.
- An event held by several calendars — an invitation copied into the user's own calendar, a team meeting, an event shared twice — was listed once per calendar: it is now listed once, the copy of the calendar the server lists first — or the copy carrying the change, when one calendar modified an occurrence, cancelled it (`EXDATE` or a cancelled `RECURRENCE-ID`) or moved it out of the range and another did not — and `check_availability` lists an all-day event once too. Two occurrences of one series that were moved onto the same time stay two entries.

## [4.2.1] - 2026-11-11

### Fixed
- `DAV_TOKEN_COMMAND` runs through the system shell: `cmd.exe` on Windows, where `/bin/sh` does not exist and the server got no token, and `/bin/sh` on macOS and Linux as before.

## [4.2.0] - 2026-11-02

### Fixed
- An event of no duration at the start of a page or a range was left out by the server, and a meeting at the same time could go with it.
- A page next to a warning no longer says that nothing remains, a page after the last event says so instead of "No events found", a series of exactly 10 000 occurrences is no longer reported as cut, `get_next_event` no longer calls an exact answer incomplete, and a cursor warns when the event it had counted is gone.

### Added
- `all_attendees` on `get_events_in_range`, `get_todays_schedule` and `search_events` lists every attendee of each event, to use with a small `limit`. `get_next_event` always does.

## [4.1.0] - 2026-11-02

Load on the calendar server, measured on a real account (one call each, fresh process):

| Call | 4.0.0 | 4.1.0 |
|---|---|---|
| `update_event` / `delete_event` on a UID absent from the default calendar | 25 MB, 11 s | 36 KB, 2 s |
| `search_contacts`, `get_contact_details` | 6 to 9 MB each | 7 KB |
| `list_invitations` | no request at all, always "no pending invitations" | works, one 30-day read |
| `get_events_in_range` over 5 years | 25 MB | refused without a request (92 days at most) |

DAV errors, timeouts and retries (#13) and pagination with 92-day ranges (#19) are by Crash--.

### Fixed
- An unknown UID read every event of the calendar(s) after the server had already answered "no such UID" to the filtered query (tens of megabytes on a large calendar, for the same answer). The full read is now kept for servers that refuse the UID filter only.
- `search_contacts` and `get_contact_details` downloaded every contact of the address book(s) on each call: the server now matches the name (FN, N) or the organization (ORG), case-insensitive; the exact filters still apply. Servers without this filter get the full read as before.
- `list_invitations` never reached the server: it needed the principal URL from `client.account`, which `createDAVClient` does not expose, and silently answered that there was nothing pending. It now asks the calendars (the default calendar, `calendar`, or `"all"`) for events where you are an attendee with `PARTSTAT=NEEDS-ACTION`, from now to 30 days ahead by default, 50 listed at most with the total. The scheduling inbox is no longer used: it keeps every iTIP message ever received (850 on the test account, 10 s of server work per query) while the calendar holds the current state.
- `respond_to_invitation` changed the copy of the invitation in the scheduling inbox and found it through that list: it now finds the event by UID in your calendars (`calendar` optional), checks that you are one of its attendees, and changes your answer on that event; the server sends the reply (RFC 6638 implicit scheduling). Your address is `DAV_ORGANIZER_EMAIL` (or `DAV_USERNAME` when it is an e-mail address); with an SSO token it is required.
- An unreadable `timeRange` of `list_invitations` is an error instead of being ignored.
- A failing DAV read (401, 413, 429, 500, or an error inside a 207) or an unknown calendar or address book name is an error for the assistant, with its status and what to do. Objects that could not be read are named next to the result, and so is a calendar this account has no access to: the other calendars still answer, and `check_availability` then says availability is unknown.
- Every DAV request has a 30 second timeout and is cancelled with its tool call. A read is retried only on 429, 503 and network errors, and `Retry-After` is honoured up to 10 seconds.
- PUT and DELETE are never retried. A write without an answer says that its outcome is unknown and must be checked first.
- An event that cannot be read or expanded is named next to the result, and `check_availability` then says availability is unknown, instead of "No events found" or "You are free".
- A series is read up to 10 000 occurrences in a range instead of 100, and a warning says when it is cut.

### Changed
- Node.js >= 20.3 is required (`AbortSignal.any`).
- Events and contacts are read with one query that returns the data, without a multiget.
- `tsdav` is pinned to exactly 2.5.0: the fetch guard and the reads depend on how it works inside, and a published package has no lockfile.
- An event shows its first 10 attendees and how many more it has.
- `get_events_in_range`, `get_todays_schedule` and `search_events` take `limit` (default 50, maximum 100) and `cursor`, and return `nextCursor` while events remain.
- A date range covers 92 days at most, including in `check_availability`.

## [4.0.0] - 2026-11-01

### Added
- Prior approval of every write by the user, asked by the server itself through MCP elicitation (`DAV_APPROVAL=elicit`, the default): `create_event`, `update_event`, `delete_event`, `add_alarm`, `remove_alarm`, `respond_to_invitation`, `create_contact`, `update_contact` and `delete_contact` show the exact action (dates as parsed, current event or contact, attendees who will receive an e-mail, a unique reference) and write only on accept. Prompts in English or French (`USER_LANGUAGE`), `DAV_APPROVAL_TIMEOUT_MS`.
- `scripts/live-approval.mjs`: live test of the approvals on a real calendar and address book.

### Changed
- **Breaking**: with an MCP client that does not support elicitation, write tools now return an error and write nothing. Set `DAV_APPROVAL=client` to keep the 3.x behaviour when your client confirms writes itself.

### Fixed
- "next 7 days", "the next 2 weeks", "les 10 prochains jours" covered a single day (chrono-node reads "next 7 days" as the day in 7 days): they now cover today and the following days.

## [3.3.0] - 2026-11-01

### Fixed
- `check_availability` marked whole days busy as soon as the range met an all-day event (holiday, trade show, custody days), and a multi-day all-day event swallowed the meetings of the following days: the server free-busy report cannot tell such markers from meetings. Busy periods are now computed from the events, all-day events are listed apart, and periods ending on another day show their date.
- Events that started before the queried range but overlap it (a multi-day all-day event, a meeting already running, a recurring occurrence) were dropped by every read tool.
- `search_events` truncated the events to 50 before filtering by keyword, so matches beyond the first 50 events of the range were never found; `get_events_in_range` truncated silently. Both now work on the whole range and say when only the first 50 are shown.
- `check_availability` with `calendar: "all"` only queried the first calendar.

### Added
- `check_availability` `all_day_busy` option (count all-day events as busy).
- All-day events are shown as dates (`Thu, Nov 5 – Sun, Nov 8 (all day)`) instead of `12:00 AM - 12:00 AM`.

## [3.2.0] - 2026-11-01

### Fixed
- `get_events_in_range` with a period ("next week", "this week", "next month", "next weekend", and the French forms "la semaine prochaine", "ce mois-ci"…) returned a single day (chrono-node reads "next week" as today + 7 days), often an empty one. Periods now cover the whole week (Monday to Sunday), month or weekend.
- With tsdav 2.5 (native fetch, no cross-fetch), `DAV_HREF_PREFIX` rewriting goes through tsdav's `fetch` option: the previous cross-fetch patch made the server fail at startup.

### Changed
- Dependencies: tsdav 2.5, @modelcontextprotocol/sdk 1.32, zod 4.6, chrono-node 2.10, TypeScript 7, vitest 5; CI actions v7.

## [3.1.0] - 2026-10-31

### Added
- `DAV_AUTH_METHOD=command`: the Bearer token comes from an external broker (`DAV_TOKEN_COMMAND`) and is refreshed before every call.
- `DAV_HREF_PREFIX` for servers published behind a prefix-stripping reverse proxy (Twake Calendar / OpenPaaS under `/dav`).
- `create_event` accepts attendees; the organizer comes from `DAV_ORGANIZER_EMAIL` / `DAV_ORGANIZER_NAME`.
- `DAV_RECURRING_WRITES=false` makes `update_event` / `delete_event` refuse recurring series and occurrences.

### Fixed
- `update_event` / `delete_event` find events by UID with a server-side query (some servers do not return every object on a full-collection query).

### Changed
- Node.js >= 20 is required (Node 18 is end-of-life).
- Repository moved to the [LINAGORA organisation](https://github.com/linagora/mcp-twake-dav); README rewritten (Twake.ai positioning, Twake Calendar setup, installation for Claude Desktop, Claude Code and Hermes Agent, recommended safe configuration).
- Community files: Code of Conduct, Security Policy, Contributing guide with DCO, issue and pull request templates, CI (Node 20 and 22) and Dependabot.

## Earlier versions

See the [git history](https://github.com/linagora/mcp-twake-dav/commits/master) and the [npm versions](https://www.npmjs.com/package/mcp-twake-dav?activeTab=versions).
