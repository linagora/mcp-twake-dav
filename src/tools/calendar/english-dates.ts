/**
 * Dates and times written in English or in ISO 8601, which chrono-node reads.
 *
 * It reads "05/01/2027" as Americans write it, 1 May, where most of the world writes 5 January. In a calendar a wrong
 * day is worse than a refusal, after which the caller asks again.
 */

import * as chrono from 'chrono-node';

/** The two numbers of "05/01", with or without a year, or those of "05-01-2027" and "05.01.2027": without one, "10.05" is a time */
const DAY_AND_MONTH = /(?<![\d/.-])(?<first>\d{1,2})(?:\/|(?<separator>[.-])(?=\d{1,2}\k<separator>\d))(?<second>\d{1,2})(?!\d)/g;

/**
 * The dates an expression gives, as chrono.parse() finds them
 *
 * @throws When the day and the month of one of them may be the other way round
 */
export function readEnglish(expression: string, now: Date, options?: chrono.ParsingOption): chrono.ParsedResult[] {
  for (const { groups } of expression.matchAll(DAY_AND_MONTH)) {
    const [first, second] = [Number(groups!.first), Number(groups!.second)];
    if (first <= 12 && second <= 12 && first !== second) {
      throw new Error(`Ambiguous date in "${expression}": the day or the month may come first. Write it as YYYY-MM-DD.`);
    }
  }
  return chrono.parse(expression, now, options);
}
