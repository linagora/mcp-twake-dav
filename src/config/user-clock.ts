/**
 * Sets the clock of this process to the user's time zone. The tools read "2pm", "today" and "next week" on that clock,
 * and the machine may keep another one: a server in UTC, a laptop that travels.
 *
 * Only the name of a time zone does: any other value leaves the clock of the machine.
 */
export function setUserClock(timeZone: string | undefined): void {
  if (!timeZone) return;
  try {
    // TZ needs the exact name: "Europe/Paris" for "europe/paris"
    const name = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
    // from Node.js 22 on, Intl also takes an offset, "+02:00": TZ does not
    if (!/^[+-]/.test(name)) process.env.TZ = name;
  } catch {
    // RangeError: not a time zone
  }
}
