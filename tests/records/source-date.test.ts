/** @fileoverview Every date shape the free-text sources publish, copied from their data. */
import { expect, it } from 'vitest';
import {
  readDate,
  readDateParts,
  readTerminalYear,
} from '../../src/services/genealogy/source-date.js';

const years = [1600, 1999] as const;

it.each([
  ['3 Jun 1867', 1867, 6, 3],
  ['31-Jul-1896', 1896, 7, 31],
  ['Apr 10 1886', 1886, 4, 10],
  ['Aug 21st, 1944', 1944, 8, 21],
  ['Aug11th1944', 1944, 8, 11],
  ['Aug151944', 1944, 8, 15],
  ['Sept/1/1944', 1944, 9, 1],
  ['August 10,1937', 1937, 8, 10],
  ['Thu Feb 20 1879', 1879, 2, 20],
  ['10/14/1864', 1864, 10, 14],
  ['1/5/ 1864', 1864, 1, 5],
  ['1850-03-04', 1850, 3, 4],
  ['1915-12-31T00:00:00.000', 1915, 12, 31],
  ['11 Jan1898', 1898, 1, 11],
])('reads %j to the day', (raw, year, month, day) => {
  expect(readDate(raw, { years })).toEqual({
    date: { raw, year, month, day },
    years: [year, year],
  });
});

it.each([
  ['1701 Sep', 1701, 9],
  ['Sept, 1835', 1835, 9],
  ['4/1826', 1826, 4],
  // Two days, so neither is stated.
  ['2 or 3 Mar 1899', 1899, 3],
])('reads %j to the month', (raw, year, month) => {
  expect(readDate(raw, { years }).date).toEqual({ raw, year, month });
});

it.each([
  ['1780', 1780],
  // Two months, a misspelled month, and an impossible month leave the year alone.
  ['Jan-Mar 1901', 1901],
  ['28 Sug 1871', 1871],
  ['13/10/1909', 1909],
  ['1898-050-9', 1898],
])('keeps only the year of %j', (raw, year) => {
  expect(readDate(raw, { years }).date).toEqual({ raw, year });
});

it.each([
  ['1772, 1774', 1772, 1774],
  ['1777, 1778, 1779', 1777, 1779],
  ['1683 - 1686', 1683, 1686],
  ['1777-80', 1777, 1780],
  ['1763-5', 1763, 1765],
  ['1720/21', 1720, 1721],
  ['1664/5', 1664, 1665],
])('reads %j as a span without choosing a year', (raw, from, to) => {
  expect(readDate(raw, { years })).toEqual({ date: { raw }, years: [from, to] });
});

it.each([
  // Typing errors: outside the collection's years, too short, too long, or no year at all.
  '10 Apr 1030',
  '10/10/2002',
  '28-Mar-188',
  '17563',
  '25 Sep 197?',
  'n.d.',
  'Stransky',
])('keeps %j without a year', (raw) => {
  const { date, years: span } = readDate(raw, { years });
  expect(span).toBeUndefined();
  expect(date).toMatchObject({ raw });
  expect(date).not.toHaveProperty('year');
});

it('marks approximate and uncertain dates', () => {
  expect(readDate('abt.10-Feb-1925', { years }).date).toEqual({
    raw: 'abt.10-Feb-1925',
    year: 1925,
    month: 2,
    day: 10,
    status: 'approximate',
  });
  expect(readDate('1775?', { years }).date).toEqual({
    raw: '1775?',
    year: 1775,
    status: 'uncertain',
  });
});

it('reads a two-digit year only for a collection with a known century', () => {
  expect(readDate('21-Oct-31', { years }).years).toBeUndefined();
  expect(readDate('21-Oct-31', { years, century: 1900 }).date).toEqual({
    raw: '21-Oct-31',
    year: 1931,
    month: 10,
    day: 21,
  });
  expect(readDate('May-71', { years, century: 1900 }).date).toEqual({
    raw: 'May-71',
    year: 1971,
    month: 5,
  });
  // A day and month with no year are not a year.
  expect(readDate('21-Apr', { years, century: 1900 }).years).toBeUndefined();
});

it('drops impossible parts of a date published in separate columns', () => {
  const bounds = [1763, 1954] as const;
  expect(readDateParts(['1864', '10', '9'], bounds)?.date).toEqual({
    raw: '1864 10 9',
    year: 1864,
    month: 10,
    day: 9,
  });
  expect(readDateParts(['1912', '19', '5'], bounds)?.date).toEqual({
    raw: '1912 19 5',
    year: 1912,
  });
  expect(readDateParts(['8935', '6', '1'], bounds)).toEqual({ date: { raw: '8935 6 1' } });
  expect(readDateParts([undefined, undefined], bounds)).toBeUndefined();
});

it('gives a divorce date a filterable year only when it ends in its single year', () => {
  expect(readTerminalYear('03/04/1900')).toMatchObject({
    date: { year: 1900 },
    years: [1900, 1900],
  });
  expect(readTerminalYear('1899 or 1900').years).toBeUndefined();
  expect(readTerminalYear('1904 uncertain').years).toBeUndefined();
});
