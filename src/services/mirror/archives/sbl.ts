/**
 * @fileoverview Swedish National Archives SBL person articles with qualified vital dates.
 * @module services/mirror/archives/sbl
 */
import type { GenealogyDate } from '../../genealogy/records.js';
import { monthAndDay } from '../../genealogy/source-date.js';
import { joined, present, wordsIndex } from '../row-reader.js';
import { registerReader, surnamesIndex } from '../sweden/fields.js';

const pictures = Array.from({ length: 9 }, (_, i) => ({
  file: `Image file ${i + 1}`,
  caption: `Image ${i + 1} description`,
}));

function vitalDate(
  prefix: string,
  year: string,
  month: string,
  day: string,
): GenealogyDate | undefined {
  if (!year || year === '0000') return;
  const raw = [prefix, year, month, day].filter(Boolean).join(' ');
  // A century, range, or qualified year cannot establish a single year for matching.
  if (prefix || !/^\d{1,4}$/u.test(year)) return { raw, status: prefix || 'uncertain' };
  return { raw, year: Number(year), ...monthAndDay(Number(month), Number(day)) };
}

/** Family articles use several different given-name markers, including a blank. */
export const sbl = registerReader(
  [
    'Article id',
    'Svenskt biografiskt lexikon (SBL): URI',
    'Type of article',
    'Surname',
    'Given name',
    'Gender',
    'Occupation, royal title, rank',
    'SBL volume number',
    'Page number in volume',
    'Id of main article',
    'Article author',
    'Archive',
    'Sources',
    'Printed works',
    'Curriculum vitae',
    ...['birth', 'death'].flatMap((event) => [
      `Prefix to year of ${event}`,
      `Year of ${event}`,
      `Month of ${event}`,
      `Day of ${event}`,
      `Place of ${event}`,
      `Comment on place of ${event}`,
      `Place of ${event} (physical location)`,
    ]),
    ...pictures.flatMap(({ file, caption }) => [file, caption]),
  ],
  (read, cutoff) => {
    if (read('Type of article') !== 'Person article') return;
    const first = read('Given name'),
      last = read('Surname');
    if (!first && !last) return;
    const birth = vitalDate(
      read('Prefix to year of birth'),
      read('Year of birth'),
      read('Month of birth'),
      read('Day of birth'),
    );
    const death = vitalDate(
      read('Prefix to year of death'),
      read('Year of death'),
      read('Month of death'),
      read('Day of death'),
    );
    // A ranged death can establish death without establishing a searchable year.
    // "levde" and "verksam" report when the subject was alive or active.
    const evidence =
      death && !/^(?:levde|verksam)\b/iu.test(death.raw) && /[1-9]/u.test(read('Year of death'));
    if (cutoff !== undefined && !evidence && (birth?.year === undefined || birth.year >= cutoff))
      return;
    const birthPlace = joined(read('Place of birth'), read('Place of birth (physical location)'));
    const deathPlace = joined(read('Place of death'), read('Place of death (physical location)'));
    const images = pictures.flatMap(({ file, caption }) => {
      const url = read(file),
        description = read(caption);
      return url || description ? [present({ url, description })] : [];
    });
    const uri = read('Svenskt biografiskt lexikon (SBL): URI');
    return {
      first: wordsIndex(first),
      last: surnamesIndex(last),
      place: wordsIndex(birthPlace, deathPlace),
      record: {
        record_type: 'biographical dictionary',
        persons: [{ name: [first, last].filter(Boolean).join(' '), role: 'subject' }],
        ...(uri.startsWith('https://sok.riksarkivet.se/sbl/') && { url: uri }),
        ...(death && { event_date: death }),
        ...(deathPlace && { event_place: deathPlace }),
        details: present({
          event_type: 'death',
          article_id: read('Article id'),
          volume: read('SBL volume number'),
          page: read('Page number in volume'),
          main_article_id: read('Id of main article'),
          first_name: first,
          last_name: last,
          gender: read('Gender'),
          occupation: read('Occupation, royal title, rank'),
          birth_date: birth ? present({ ...birth }) : undefined,
          birth_place: birthPlace,
          birth_place_comment: read('Comment on place of birth'),
          death_place_comment: read('Comment on place of death'),
          archive: read('Archive'),
          sources: read('Sources'),
          printed_works: read('Printed works'),
          article_author: read('Article author'),
          curriculum_vitae: read('Curriculum vitae'),
          images: images.length ? images : undefined,
        }),
      },
    };
  },
);
