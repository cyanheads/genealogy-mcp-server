/**
 * @fileoverview Read deceased estate files of the New South Wales Stamp Duties Office.
 * @module services/mirror/new-south-wales/estates
 */
import type { GenealogyDate } from '../../genealogy/records.js';
import { monthAndDay } from '../../genealogy/source-date.js';
import { dated, present, wordsIndex } from '../row-reader.js';
import { indexReader, personIndex } from './fields.js';

/** `29/12/1901`, `12/1879` or `1890`, day first. An unreadable day or month leaves the year (`2512/1919`). */
function readEstateDate(raw: string): GenealogyDate | undefined {
  if (!raw) return;
  const [, day, month, year] =
    /^(?:(?:(\d{1,2})[/.])?(\d{1,2})[/.])?(\d{4})$/u.exec(raw) ??
    /^()()\d+[/.](?:\d+[/.])?(\d{4})$/u.exec(raw) ??
    [];
  // The files start in 1880, for deaths up to a few decades earlier. A year far outside that is a typing
  // error, such as 1985 for 1885.
  if (!year || Number(year) < 1840 || Number(year) > 1960) return { raw };
  return { raw, year: Number(year), ...monthAndDay(Number(month), Number(day)) };
}

export const estates = indexReader(
  [
    'Surname',
    'FirstName',
    'Locality',
    'DateOfDeath',
    'DateDutyPaid',
    'Item',
    'Reel',
    'Remarks',
    'ID',
  ],
  (read) => {
    const surname = read('Surname');
    const given = read('FirstName');
    if (!surname && !given) return;
    const locality = read('Locality');
    const remarks = read('Remarks');
    // A `Z` entry describes the same file under its later number, often with full names instead of initials.
    const others = [
      ...remarks.matchAll(/(?:^|[.;] )or ([^.;]+)/gu),
      ...remarks.matchAll(/lists name as (.+?)(?= and locality as |\.|$)/gu),
    ].map(([, name = '']) => name);
    const otherLocality = /locality as ([^.]+)/u.exec(remarks)?.[1] ?? '';
    const died = readEstateDate(read('DateOfDeath'));
    return {
      ...personIndex(surname, given, others),
      place: wordsIndex(locality, otherLocality),
      record: {
        record_type: 'probate',
        persons: [{ name: [given, surname].filter(Boolean).join(' '), role: 'decedent' }],
        ...(died && { event_date: died }),
        ...(locality && { event_place: locality }),
        details: present({
          duty_paid: dated(readEstateDate(read('DateDutyPaid'))),
          item: read('Item'),
          reel: read('Reel'),
          remarks,
          index_id: read('ID'),
        }),
      },
    };
  },
);
