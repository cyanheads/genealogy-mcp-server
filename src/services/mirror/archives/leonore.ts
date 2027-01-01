/**
 * @fileoverview The dates in the Léonore dossier export describe birth, not investiture.
 * @module services/mirror/archives/leonore
 */
import { readPartialDate } from '../../genealogy/source-date.js';
import { surnameIndex } from '../name-tokens.js';
import { dated, present, rowReader, wordsIndex } from '../row-reader.js';
import { archiveAliases } from './aliases.js';

/** The collection is restricted by the publisher to deaths before 1977. */
export const leonore = rowReader(
  [
    'id_legionnaire',
    'nom',
    'autre_nom',
    'prenoms',
    'sexe',
    'date_naissance',
    'lieu_naissance',
    'id_wikidata',
    'cote',
    'dossier',
    'url_leonore',
  ],
  (read) => {
    const first = read('prenoms'),
      last = read('nom'),
      alias = read('autre_nom');
    if (!first && !last && !alias) return;
    const raw = read('date_naissance');
    const iso = raw.replace(/^(\d{2})-(\d{2})-(\d{4})$/u, '$3-$2-$1');
    const birth = raw && raw !== '0000-00-00' ? { ...readPartialDate(iso), raw } : undefined;
    const place = read('lieu_naissance');
    const url = read('url_leonore');
    const notice = URL.parse(url);
    return {
      first: wordsIndex(
        first,
        ...Array.from(archiveAliases('fr_leonore', alias), (name) => name.first ?? ''),
      ),
      last: [surnameIndex(last), surnameIndex(alias)].filter(Boolean).join(' '),
      record: {
        record_type: 'honour dossier',
        persons: [{ name: [first, last || alias].filter(Boolean).join(' '), role: 'recipient' }],
        ...(birth && { event_date: birth }),
        ...(place && { event_place: place }),
        ...(notice?.origin === 'https://www.leonore.archives-nationales.culture.gouv.fr' &&
          !notice.username &&
          !notice.password &&
          notice.pathname.startsWith('/ui/notice/') && { url }),
        details: present({
          event_type: 'birth',
          id_legionnaire: read('id_legionnaire'),
          first_name: first,
          last_name: last,
          aliases: alias,
          sex: read('sexe'),
          birth_date: dated(birth),
          birth_place: place,
          cote: read('cote'),
          dossier: read('dossier'),
          id_wikidata: read('id_wikidata'),
        }),
      },
    };
  },
);
