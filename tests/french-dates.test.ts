/**
 * Dates written in French, read by every calendar tool: whole, or not at all. A date read by halves
 * is a wrong day in a calendar, where a refusal lets the caller ask again.
 */

import { describe, expect, it } from 'vitest';
import { parseMoment, parseNaturalDateRange } from '../src/tools/calendar/utils.js';

// Friday 25 December 2026, 20:00 local time
const FRIDAY = new Date(2026, 11, 25, 20, 0, 0);
// Monday 2 November 2026, 10:00 local time
const MONDAY = new Date(2026, 10, 2, 10, 0, 0);

const pad = (n: number) => String(n).padStart(2, '0');
const day = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
/** "2026-12-26" for one day, "2027-01-05 2027-01-09" for several */
const days = (expression: string, now = FRIDAY) => {
  const range = parseNaturalDateRange(expression, now);
  if (!range) return null;
  const [start, end] = [day(new Date(range.start)), day(new Date(range.end))];
  return start === end ? start : `${start} ${end}`;
};
/** "2026-12-26 14:30" */
const moment = (expression: string, side?: 'from' | 'to') => {
  const date = parseMoment(expression, FRIDAY, side);
  return date && `${day(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

describe('a day in French', () => {
  it.each([
    ["aujourd'hui", '2026-12-25'],
    ['aujourd’hui', '2026-12-25'],
    ['demain', '2026-12-26'],
    ['Demain', '2026-12-26'],
    [' demain ', '2026-12-26'],
    ['après-demain', '2026-12-27'],
    ['après demain', '2026-12-27'],
    ['hier', '2026-12-24'],
    ['avant-hier', '2026-12-23'],
    ['avant hier', '2026-12-23'],
  ])('%s', (expression, expected) => {
    expect(days(expression)).toBe(expected);
  });

  it.each([
    ['lundi', '2026-12-28'],
    ['le lundi', '2026-12-28'],
    ['dimanche', '2026-12-27'],
    ['lundi prochain', '2026-12-28'],
    ['vendredi prochain', '2027-01-01'],
    ['mardi dernier', '2026-12-22'],
    ['vendredi dernier', '2026-12-18'],
    ['mardi passé', '2026-12-22'],
    ['vendredi', '2026-12-25'],
    ['vendredi soir', '2026-12-25'],
    ['vendredi matin', '2027-01-01'],
  ])('%s, said on a Friday evening', (expression, expected) => {
    expect(days(expression)).toBe(expected);
  });

  // "vendredi prochain" is the first Friday to come, the one after is "vendredi en huit"
  it.each([
    ['lundi', '2026-11-02'],
    ['ce lundi', '2026-11-02'],
    ['lundi prochain', '2026-11-09'],
    ['lundi dernier', '2026-10-26'],
    ['vendredi', '2026-11-06'],
    ['vendredi prochain', '2026-11-06'],
  ])('%s, said on a Monday', (expression, expected) => {
    expect(days(expression, MONDAY)).toBe(expected);
  });

  it.each([
    ['28 décembre', '2026-12-28'],
    ['28 decembre', '2026-12-28'],
    ['le 28 décembre', '2026-12-28'],
    ['lundi 28 décembre 2026', '2026-12-28'],
    ['1er janvier', '2027-01-01'],
    ['1ᵉʳ janvier', '2027-01-01'],
    ['5 janv.', '2027-01-05'],
    ['5 févr. 2027', '2027-02-05'],
    ['5 déc.', '2027-12-05'],
    ['25 décembre', '2026-12-25'],
    ['le 05/01', '2027-01-05'],
    ['le 5/1/2027', '2027-01-05'],
    ['mardi 05/01/2027', '2027-01-05'],
    ['mardi le 5 janvier', '2027-01-05'],
    ['mardi 05/01/27', '2027-01-05'],
    ['samedi 2026-12-26', '2026-12-26'],
  ])('%s', (expression, expected) => {
    expect(days(expression)).toBe(expected);
  });

  it.each([
    ['janvier', 'janv.', 'jan', '2027-01-31'],
    ['février', 'févr.', 'fev', '2027-02-28'],
    ['mars', 'mars', 'mars', '2027-03-31'],
    ['avril', 'avr.', 'avr', '2027-04-30'],
    ['mai', 'mai', 'mai', '2027-05-31'],
    ['juin', 'juin', 'juin', '2027-06-30'],
    ['juillet', 'juil.', 'juil', '2027-07-31'],
    ['août', 'août', 'aout', '2027-08-31'],
    ['septembre', 'sept.', 'sep', '2027-09-30'],
    ['octobre', 'oct.', 'oct', '2027-10-31'],
    ['novembre', 'nov.', 'nov', '2027-11-30'],
    ['décembre', 'déc.', 'dec', '2026-12-31'],
  ])('the last day of %s, %s or %s', (name, abbreviated, short, expected) => {
    const last = expected.slice(-2);
    for (const month of [name, abbreviated, short]) {
      expect(days(`${last} ${month}`)).toBe(expected);
      expect(days(`le ${last} ${month}`)).toBe(expected);
    }
  });

  // Without a month or a year: the next one, or the last one when it is nearer and only it falls on the weekday given
  it.each([
    ['le 28', '2026-12-28'],
    ['le 25', '2026-12-25'],
    ['le 5', '2027-01-05'],
    ['le 1er', '2027-01-01'],
    ['mercredi 6', '2027-01-06'],
    ['mercredi 16', '2026-12-16'],
    ['jeudi 3 décembre', '2026-12-03'],
    ['mardi 22 décembre 2026', '2026-12-22'],
  ])('%s', (expression, expected) => {
    expect(days(expression)).toBe(expected);
  });

  it.each<[string, Date, string]>([
    ['le 31', MONDAY, '2026-12-31'],
    ['le 30', new Date(2027, 0, 31), '2027-03-30'],
    ['le 29 février', new Date(2028, 2, 1), '2032-02-29'],
  ])('%s is in the next month or year that has one', (expression, now, expected) => {
    expect(days(expression, now)).toBe(expected);
  });

  it.each([
    ['dans 2 jours', '2026-12-27'],
    ['dans un jour', '2026-12-26'],
    ['dans deux semaines', '2027-01-08'],
    ['dans une semaine', '2027-01-01'],
    ['dans trois jours', '2026-12-28'],
    ['dans quatre jours', '2026-12-29'],
    ['dans cinq jours', '2026-12-30'],
    ['dans six jours', '2026-12-31'],
    ['dans sept jours', '2027-01-01'],
    ['dans huit semaines', '2027-02-19'],
    ['dans neuf jours', '2027-01-03'],
    ['dans dix jours', '2027-01-04'],
    ['dans quinze semaines', '2027-04-09'],
    ['il y a 3 jours', '2026-12-22'],
  ])('%s', (expression, expected) => {
    expect(days(expression)).toBe(expected);
  });

  it.each([
    ['ce soir', '2026-12-25'],
    ['cet après-midi', '2026-12-25'],
    ['demain matin', '2026-12-26'],
    ['mercredi 6 janvier à 14h', '2027-01-06'],
    ['demain de 14h à 16h', '2026-12-26'],
    ['demain entre 14h et 16h30', '2026-12-26'],
    ['demain 14h-16h', '2026-12-26'],
  ])('%s: the whole day', (expression, expected) => {
    expect(days(expression)).toBe(expected);
  });
});

describe('several days in French', () => {
  it.each([
    ['du 5 au 9 janvier', '2027-01-05 2027-01-09'],
    ['du 5 au 9', '2027-01-05 2027-01-09'],
    ['du 5 au 9 mars', '2027-03-05 2027-03-09'],
    ['du lundi 4 au vendredi 8 janvier 2027', '2027-01-04 2027-01-08'],
    ['du 28 décembre au 2 janvier', '2026-12-28 2027-01-02'],
    ['du 20 décembre au 2 janvier', '2026-12-20 2027-01-02'],
    ['du 28 au 3 janvier', '2026-12-28 2027-01-03'],
    ['du 05/01/2027 au 09/01/2027', '2027-01-05 2027-01-09'],
    ['du 2027-01-05 au 2027-01-09', '2027-01-05 2027-01-09'],
    ['entre le 5 et le 9 janvier', '2027-01-05 2027-01-09'],
    ['de lundi à vendredi', '2026-12-28 2027-01-01'],
    ['du lundi au vendredi 8 janvier', '2027-01-04 2027-01-08'],
    ['de demain à mardi', '2026-12-26 2026-12-29'],
    ["d'aujourd'hui à lundi", '2026-12-25 2026-12-28'],
    ['de mardi dernier à hier', '2026-12-22 2026-12-24'],
    ['de demain matin à lundi soir', '2026-12-26 2026-12-28'],
    ['de lundi dernier à mercredi', '2026-12-21 2026-12-23'],
    ['du 1er mars au 15', '2027-03-01 2027-03-15'],
    ['du 20 décembre au 24', '2027-12-20 2027-12-24'],
    ['du 20 décembre au 28', '2026-12-20 2026-12-28'],
    ['du 24 au 26', '2026-12-24 2026-12-26'],
    ["d'hier à demain", '2026-12-24 2026-12-26'],
    ['du 29 février au 3 mars', '2028-02-29 2028-03-03'],
    ['du 28 décembre au 1er', '2026-12-28 2027-01-01'],
    ['du lundi 1er mars au vendredi 5', '2027-03-01 2027-03-05'],
    ['du 5 janvier à 9h au 6 janvier à 10h', '2027-01-05 2027-01-06'],
    ['5 janvier – 9 janvier', '2027-01-05 2027-01-09'],
  ])('%s', (expression, expected) => {
    expect(days(expression)).toBe(expected);
  });

  it.each([
    ['de lundi à vendredi', '2026-11-02 2026-11-06'],
    ['du 30 octobre au 4', '2026-10-30 2026-11-04'],
    ['du 31 au 1er', '2026-12-31 2027-01-01'],
  ])('%s, said on Monday 2 November', (expression, expected) => {
    expect(days(expression, MONDAY)).toBe(expected);
  });

  it.each([
    ['la semaine du 5 janvier', '2027-01-04 2027-01-10'],
    ['semaine du 28', '2026-12-28 2027-01-03'],
    ['la semaine du 4 au 8 janvier', '2027-01-04 2027-01-08'],
    ['janvier', '2027-01-01 2027-01-31'],
    ['en février 2027', '2027-02-01 2027-02-28'],
    ['janvier 2028', '2028-01-01 2028-01-31'],
    ['le mois de décembre', '2026-12-01 2026-12-31'],
    ["le mois d'avril", '2027-04-01 2027-04-30'],
    ["le mois d'oct", '2027-10-01 2027-10-31'],
    ['ce mois', '2026-12-01 2026-12-31'],
  ])('%s', (expression, expected) => {
    expect(days(expression)).toBe(expected);
  });
});

describe('a date and time in French', () => {
  it.each([
    ['demain à 14h30', '2026-12-26 14:30'],
    ['demain 14 h 30', '2026-12-26 14:30'],
    ['demain 14:30', '2026-12-26 14:30'],
    ['demain à 14 heures', '2026-12-26 14:00'],
    ['demain vers 9h', '2026-12-26 09:00'],
    ['demain à midi', '2026-12-26 12:00'],
    ['ce midi', '2026-12-25 12:00'],
    ['demain à 0h', '2026-12-26 00:00'],
    // midnight ends the day it is said of, and "ce soir à minuit" is still to come
    ['demain à minuit', '2026-12-27 00:00'],
    ['ce soir à minuit', '2026-12-26 00:00'],
    ['demain matin', '2026-12-26 08:00'],
    ['demain après-midi', '2026-12-26 14:00'],
    ['demain après midi', '2026-12-26 14:00'],
    ['demain en soirée', '2026-12-26 18:00'],
    ['demain dans la soirée', '2026-12-26 18:00'],
    ['demain matin à 9h', '2026-12-26 09:00'],
    ["demain dans l'après-midi à 3h", '2026-12-26 15:00'],
    ['demain soir à 8h', '2026-12-26 20:00'],
    ['ce matin', '2026-12-25 08:00'],
    ['cette après-midi', '2026-12-25 14:00'],
    ['ce soir', '2026-12-25 18:00'],
    ['ce soir à 21h', '2026-12-25 21:00'],
    ['ce soir à 17h30', '2026-12-25 17:30'],
    ['à 14h', '2026-12-25 14:00'],
    ['a 14h', '2026-12-25 14:00'],
    ['14h30', '2026-12-25 14:30'],
    ['14 heures', '2026-12-25 14:00'],
    ['minuit', '2026-12-26 00:00'],
    ['2026-12-26 14h30', '2026-12-26 14:30'],
    ['2026-12-26 à 14:30', '2026-12-26 14:30'],
    ['26/12/2026 14h30', '2026-12-26 14:30'],
    ['05/01/2027 à 14h30', '2027-01-05 14:30'],
    ['5 oct 14h30', '2027-10-05 14:30'],
    ['12 nov. 9h', '2027-11-12 09:00'],
    ['lundi prochain à 10:00', '2026-12-28 10:00'],
    ['15 mars 14:00', '2027-03-15 14:00'],
    ['5 septembre 2027 14:00', '2027-09-05 14:00'],
    ['mercredi 6 janvier 2027 à 9h30', '2027-01-06 09:30'],
    ['mercredi 6, 9h30', '2027-01-06 09:30'],
    ['après\u2011demain à 14\u202Fh\u202F30', '2026-12-27 14:30'], // as typography spaces and hyphenates it
    ['2026-12-26 à 14:30:00', '2026-12-26 14:30'],
    ['28 decembre', '2026-12-28 12:00'],
    ['demain', '2026-12-26 12:00'],
    ['maintenant', '2026-12-25 20:00'],
    ['dans 2 heures', '2026-12-25 22:00'],
    ['dans 2h', '2026-12-25 22:00'],
    ['dans une heure', '2026-12-25 21:00'],
    ['dans 30 minutes', '2026-12-25 20:30'],
    ['dans 30 min', '2026-12-25 20:30'],
  ])('%s', (expression, expected) => {
    expect(moment(expression)).toBe(expected);
  });

  // It is Friday, 20:00
  it.each([
    ['mardi à 10h', '2026-12-29 10:00'],
    ['vendredi à 22h', '2026-12-25 22:00'],
    ['vendredi à 10h', '2027-01-01 10:00'],
    ['vendredi dernier à 10h', '2026-12-18 10:00'],
  ])('%s is to come, unless it says otherwise', (expression, expected) => {
    expect(moment(expression)).toBe(expected);
  });

  // What gives no time covers its whole day, or its part of the day, when it starts or ends a period
  it.each([
    ['demain', '2026-12-26 00:00', '2026-12-27 00:00'],
    ['vendredi', '2026-12-25 00:00', '2026-12-26 00:00'],
    ['demain matin', '2026-12-26 00:00', '2026-12-26 12:00'],
    ['demain après-midi', '2026-12-26 12:00', '2026-12-26 18:00'],
    ['demain soir', '2026-12-26 17:00', '2026-12-27 00:00'],
    ['demain à 14h30', '2026-12-26 14:30', '2026-12-26 14:30'],
  ])('a period from %s, or to it', (expression, from, to) => {
    expect(moment(expression, 'from')).toBe(from);
    expect(moment(expression, 'to')).toBe(to);
  });

  it.each([
    'mardi 28 decembre', // a Monday, which new Date() makes 28 December 2001
    'mercredi 6 mars prochain',
    'la semaine prochaine',
    'demain à 25h',
    'demain matin à 14h',
    'demain soir à 3h',
    'demain soir à 12h',
    'demain après-midi à 0h',
    'dimanche 28 décembre à 10h', // a Monday, and a Sunday a year before
    'jeu. 7',
    'jeu. 05/01',
    'mar. 05/01',
    'mar. prochain',
    'mar. dernier',
    'semaine 3',
    'fin 2027',
    'de\u0301but 2027', // an accent on its own
    'les 5 et 6',
  ])('refuses %s', (expression) => {
    expect(moment(expression)).toBeNull();
  });
});

describe('English and ISO 8601 are read as before', () => {
  it.each([
    ['tomorrow at 2pm', '2026-12-26 14:00'],
    ['next Monday at 10am', '2026-12-28 10:00'],
    ['January 5, 2027 at 9:30', '2027-01-05 09:30'],
    ['Mar 5 at 9am', '2027-03-05 09:00'],
    ['Dec 22', '2026-12-22 12:00'],
    ['Tue, Jan 5, 10:00 AM - 11:00 AM', '2027-01-05 10:00'],
    ['tomorrow 10.05', '2026-12-26 10:05'],
    ['tomorrow 9.10-10.10', '2026-12-26 09:10'],
    ['2027-01-05T09:30:00', '2027-01-05 09:30'],
    ['2027-1-5', '2027-01-05 12:00'],
    ['2027/01/05', '2027-01-05 12:00'],
    ['in 2 hours', '2026-12-25 22:00'],
  ])('%s', (expression, expected) => {
    expect(moment(expression)).toBe(expected);
    expect(moment(expression, 'from')).toBe(expected);
    expect(moment(expression, 'to')).toBe(expected);
  });

  it.each([
    ['tomorrow', '2026-12-26'],
    ['2026-12-26 to 2026-12-28', '2026-12-26 2026-12-28'],
    ['January 5 to January 9', '2027-01-05 2027-01-09'],
  ])('%s, as days', (expression, expected) => {
    expect(days(expression)).toBe(expected);
  });

  it.each([
    ['13/01/2027', '2027-01-13'],
    ['01/13/2027', '2027-01-13'],
    ['05/05/2027', '2027-05-05'],
  ])('%s, the same day whether the day or the month comes first', (expression, expected) => {
    expect(moment(expression)).toBe(`${expected} 12:00`);
    expect(days(expression)).toBe(expected);
  });

  it.each([
    '05/01/2027',
    '05/01/27',
    '5/1',
    '05-01-2027',
    '05.01.2027',
    '05/01/2027 14:30',
    'Friday 05/01/2027',
    '05/01/2027 to 13/01/2027',
  ])('except %s: 5 January, or 1 May', (expression) => {
    expect(() => moment(expression)).toThrow('YYYY-MM-DD');
    expect(() => days(expression)).toThrow('YYYY-MM-DD');
  });

  it('except a period whose end alone is two dates', () => {
    expect(() => days('2027-01-04 to 05/01/2027')).toThrow('YYYY-MM-DD');
  });

  it('a month in ISO 8601, which chrono-node does not know', () => {
    expect(parseMoment('2027-01', FRIDAY)).toEqual(new Date(Date.UTC(2027, 0, 1)));
  });

  it('an unknown expression is refused', () => {
    expect(moment('not a date')).toBeNull();
  });
});

// Read by halves, each of these gives a day the user did not name
describe('refuses what it cannot read whole', () => {
  it.each([
    'mardi 28 décembre', // a Monday
    'le 31 avril',
    'après après-demain',
    'demain ou lundi',
    'lundi en huit',
    'dans huit jours', // a week in everyday French, a day more by the count
    'dans 15 jours', // two weeks, likewise
    'début janvier',
    'demain à 25h',
    'demain à 14h75',
    '5 janvier 1430',
    'du 9 janvier 2027 au 5 janvier 2027',
    'de demain à hier',
    'du 30 au 2 mars', // no 30 February
    'du 29 février au 3 mars 2027',
    'du lundi 5 au 9 janvier', // a Tuesday
    'entre 14h et 16h',
    '10h et demie',
    '10h moins le quart',
    'de lundi à 14h',
    '5 janvier 14',
    'mercredi 6 mars prochain',
    'next lundi',
    'du constructor au 5 janvier',
    'avant 18h',
    '9h-17h',
  ])('%s', (expression) => {
    expect(days(expression)).toBeNull();
  });
});
