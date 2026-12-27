/** @fileoverview End-to-end two-pass streaming, schema/license guards, privacy scrubbing, and search tests for Enslaved.org (#70). */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { defineMirror } from '@cyanheads/mcp-ts-core/mirror';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type GenealogyRecord, recordSchema } from '../../src/services/genealogy/records.js';
import { formatData } from '../../src/services/genealogy/tool-fields.js';
import { SourceIdentityError } from '../../src/services/mirror/download.js';
import {
  enslavedFiles,
  enslavedHook,
  enslavedProtected,
  enslavedSeveralPlaces,
  enslavedSource,
  enslavedTraits,
} from '../../src/services/mirror/enslaved/source.js';
import type { WikibaseEntity } from '../../src/services/mirror/enslaved/wikibase-stream.js';
import { executeSearchQuery } from '../../src/services/mirror/mirror-query-worker.js';
import { readMirrorRows } from '../../src/services/mirror/mirror-reader.js';
import type { MirrorFile } from '../../src/services/mirror/mirror-sources.js';
import { sourceStore, verifyStore } from '../../src/services/mirror/mirror-store.js';
import { verifiedFileStats } from '../../src/services/mirror/mirror-sync.js';
import { nameTokens } from '../../src/services/mirror/name-tokens.js';

const itemVal = (id: string) => ({
  snaktype: 'value' as const,
  datavalue: {
    type: 'wikibase-entityid' as const,
    value: { 'entity-type': 'item', 'numeric-id': Number(id.slice(1)), id },
  },
  datatype: 'wikibase-item',
});

const strVal = (value: string) => ({
  snaktype: 'value' as const,
  datavalue: { type: 'string' as const, value },
  datatype: 'string',
});

const timeVal = (time: string, precision: number) => ({
  snaktype: 'value' as const,
  datavalue: {
    type: 'time' as const,
    value: { time, precision, timezone: 0, before: 0, after: 0 },
  },
  datatype: 'time',
});

const qtyVal = (amount: string) => ({
  snaktype: 'value' as const,
  datavalue: { type: 'quantity' as const, value: { amount, unit: '1' } },
  datatype: 'quantity',
});

const refP6 = (...sourceIds: string[]) => [{ snaks: { P6: sourceIds.map((id) => itemVal(id)) } }];

/** Minimal core Wikibase properties and class items validated on every Enslaved.org build. */
function coreSchemaEntities(): WikibaseEntity[] {
  const props: Array<[string, string, string]> = [
    ['P1', 'wikibase-item', 'instance of'],
    ['P15', 'wikibase-item', 'hasLicenseInfo'],
    ['P17', 'wikibase-item', 'hasParticipantRole'],
    ['P20', 'string', 'hasName'],
    ['P27', 'wikibase-item', 'atPlace'],
    ['P28', 'time', 'date'],
    ['P33', 'wikibase-item', 'hasPersonStatus'],
    ['P39', 'wikibase-item', 'hasInterAgentRelationshipTypeTo'],
    ['P40', 'wikibase-item', 'isRelationshipTo'],
  ];
  const items: Array<[string, string]> = [
    ['Q410', 'Person'],
    ['Q238', 'Event'],
    ['Q301', 'Place'],
    ['Q67', 'Entity with Provenance'],
    ['Q78', 'CC BY 4.0'],
  ];
  return [
    ...props.map(
      ([id, datatype, label]): WikibaseEntity => ({
        type: 'property',
        id,
        datatype,
        labels: { en: { value: label } },
      }),
    ),
    ...items.map(
      ([id, label]): WikibaseEntity => ({
        type: 'item',
        id,
        labels: { en: { value: label } },
      }),
    ),
  ];
}

/**
 * Representative MediaWiki dump modeled verbatim on the captured Enslaved.org entities
 * (`Q2024` Catherina, `Q9452` Antonio, `Q1534` Maria, `Q1535` Reinaldo, `Q125` George Hay,
 * `Q1322` Inventory of Antonio with `P29`, `Q10152` Eléonore Voyage with `P29`, `Q1255`
 * Plantation of Garces with 4-level `P7` hierarchy, `Q1209`/`Q9868` with `P25`, `Q9866`
 * SlaveVoyages with JSDP DOI) plus post-cutoff privacy edge cases and direct P43/P38/P37/P44/P48.
 */
function buildFixtureEntities(): WikibaseEntity[] {
  const largeP29 = Array.from({ length: 120 }, (_, i) => ({
    mainsnak: itemVal('Q169'),
    qualifiers: { P17: [itemVal(`Q${50000 + i}`)] },
  }));
  const largeP25 = Array.from({ length: 120 }, (_, i) => ({
    mainsnak: itemVal(`Q${60000 + i}`),
  }));

  return [
    ...coreSchemaEntities(),
    // Vocab items
    { type: 'item', id: 'Q294', labels: { en: { value: 'Female' } } },
    { type: 'item', id: 'Q296', labels: { en: { value: 'Male' } } },
    { type: 'item', id: 'Q109', labels: { en: { value: 'Enslaved Person' } } },
    { type: 'item', id: 'Q112', labels: { en: { value: 'Enslaver or Owner' } } },
    { type: 'item', id: 'Q169', labels: { en: { value: 'Enslaved Person' } } },
    { type: 'item', id: 'Q195', labels: { en: { value: 'Owner' } } },
    { type: 'item', id: 'Q350', labels: { en: { value: 'Participant' } } },
    { type: 'item', id: 'Q250', labels: { en: { value: 'Inventory' } } },
    { type: 'item', id: 'Q146', labels: { en: { value: 'Voyage' } } },
    { type: 'item', id: 'Q147', labels: { en: { value: 'Birth' } } },
    { type: 'item', id: 'Q148', labels: { en: { value: 'Death' } } },
    { type: 'item', id: 'Q310', labels: { en: { value: 'Census' } } },
    { type: 'item', id: 'Q425', labels: { en: { value: 'Adult' } } },
    { type: 'item', id: 'Q519', labels: { en: { value: 'Angola' } } },
    { type: 'item', id: 'Q87', labels: { en: { value: 'Agriculture, Husbandry, and Forestry' } } },
    // Age records (Q424)
    {
      type: 'item',
      id: 'Q4',
      labels: { en: { value: 'Age 30' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q424') }],
        P3: [{ mainsnak: qtyVal('+30') }],
        P4: [{ mainsnak: itemVal('Q425') }],
      },
    },
    {
      type: 'item',
      id: 'Q41010',
      labels: { en: { value: 'Age 10' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q424') }],
        P3: [{ mainsnak: qtyVal('+10') }],
      },
    },
    {
      type: 'item',
      id: 'Q41003',
      labels: { en: { value: 'Age 3' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q424') }],
        P3: [{ mainsnak: qtyVal('+3') }],
      },
    },

    // Persons appear BEFORE their events, places, provenances, and projects (tests 2-pass forward refs!)
    // Q2024: Catherina (mononymous, enslaved, P39=Q112 P40=Q9452 Antonio, P46+P47 origin, Age 30)
    {
      type: 'item',
      id: 'Q2024',
      labels: { en: { value: 'Catherina' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [
          {
            mainsnak: strVal('Catherina'),
            qualifiers: { P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P31: [
          {
            mainsnak: itemVal('Q294'),
            qualifiers: { P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P33: [
          {
            mainsnak: itemVal('Q109'),
            qualifiers: { P34: [itemVal('Q1322')], P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P17: [
          {
            mainsnak: itemVal('Q169'),
            qualifiers: { P19: [itemVal('Q1322')], P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P22: [{ mainsnak: itemVal('Q87'), references: refP6('Q1209') }],
        P32: [{ mainsnak: strVal('Preta'), references: refP6('Q1209') }],
        P39: [
          {
            mainsnak: itemVal('Q112'),
            qualifiers: { P40: [itemVal('Q9452')], P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P42: [
          {
            mainsnak: itemVal('Q4'),
            qualifiers: { P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P46: [
          {
            mainsnak: itemVal('Q519'),
            qualifiers: { P47: [itemVal('Q1467')], P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
      },
    },
    // Q9452: Antonio (enslaver/owner, role always preserved, P39=Q109 P40=Q2024 + direct P41 dedup)
    {
      type: 'item',
      id: 'Q9452',
      labels: { en: { value: 'Antonio' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [
          {
            mainsnak: strVal('Antonio'),
            qualifiers: { P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P33: [
          {
            mainsnak: itemVal('Q112'),
            qualifiers: { P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P17: [
          {
            mainsnak: itemVal('Q195'),
            qualifiers: { P19: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P24: [{ mainsnak: strVal('Estate Proprietor'), references: refP6('Q1209') }],
        P39: [
          {
            mainsnak: itemVal('Q109'),
            qualifiers: { P40: [itemVal('Q2024')], P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P41: [{ mainsnak: itemVal('Q2024'), references: refP6('Q1209') }],
      },
    },
    // Q1534: Maria + Q1535: Reinaldo + Q1533: Valentim (P39+P40 family links + direct P43/P38/P37/P44/P48/P67/P68)
    {
      type: 'item',
      id: 'Q1533',
      labels: { en: { value: 'Valentim' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [{ mainsnak: strVal('Valentim'), references: refP6('Q1209') }],
      },
    },
    {
      type: 'item',
      id: 'Q1534',
      labels: { en: { value: 'Maria' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [{ mainsnak: strVal('Maria'), references: refP6('Q1209') }],
        P39: [
          {
            mainsnak: itemVal('Q253'),
            qualifiers: { P40: [itemVal('Q1533')], P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
          {
            mainsnak: itemVal('Q456'),
            qualifiers: { P40: [itemVal('Q1535')], P18: [itemVal('Q1322')] },
            references: refP6('Q1209'),
          },
        ],
        P44: [{ mainsnak: itemVal('Q2024'), references: refP6('Q1209') }],
        P67: [{ mainsnak: itemVal('Q9452'), references: refP6('Q1209') }],
      },
    },
    {
      type: 'item',
      id: 'Q1535',
      labels: { en: { value: 'Reinaldo' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [{ mainsnak: strVal('Reinaldo'), references: refP6('Q1209') }],
        P43: [{ mainsnak: itemVal('Q1534'), references: refP6('Q1209') }],
        P37: [{ mainsnak: itemVal('Q1533'), references: refP6('Q1209') }],
        P48: [{ mainsnak: itemVal('Q9452'), references: refP6('Q1209') }],
        P68: [{ mainsnak: itemVal('Q2024'), references: refP6('Q1209') }],
      },
    },
    // SlaveVoyages person (Q117883) -> flags details.overlaps_source = 'african_names'
    {
      type: 'item',
      id: 'Q117883',
      labels: { en: { value: 'Kofi' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P73: [{ mainsnak: strVal('Kofi'), references: refP6('Q9868') }],
        P71: [{ mainsnak: strVal('Cuffee'), references: refP6('Q9868') }],
        P17: [
          {
            mainsnak: itemVal('Q169'),
            qualifiers: { P19: [itemVal('Q10152')] },
            references: refP6('Q9868'),
          },
        ],
      },
    },
    // Compound surname particle + explicit P73/P72 person on cyclic place graph
    {
      type: 'item',
      id: 'Q7010',
      labels: { en: { value: 'Jean de la Croix' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [
          {
            mainsnak: strVal('Jean de la Croix'),
            qualifiers: { P18: [itemVal('Q7020')] },
            references: refP6('Q1209'),
          },
        ],
      },
    },
    // Sparse person in Mortality in the South (undated, 1850 census mortality schedules -> KEPT under cutoff!)
    {
      type: 'item',
      id: 'Q7011',
      labels: { en: { value: 'Hannah' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [{ mainsnak: strVal('Hannah'), references: refP6('Q7090') }],
      },
    },

    // --- Privacy cutoff test persons (3 post-1926 datasets: TTIF 1951, CSI Dixie 1957, BVIB 1940) ---
    // Q125: George Hay (undated in Take Them In Families 1823–1951 -> WITHHELD under cutoff=1926)
    {
      type: 'item',
      id: 'Q125',
      labels: { en: { value: 'George Hay' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [{ mainsnak: strVal('George Hay'), references: refP6('Q811255') }],
        P17: [
          {
            mainsnak: itemVal('Q350'),
            qualifiers: { P18: [itemVal('Q857146')] },
            references: refP6('Q811255'),
          },
        ],
      },
    },
    // Q8001: Living Witness (1935 event in CSI Dixie, no Death/Birth/age proof -> WITHHELD under 1926)
    {
      type: 'item',
      id: 'Q8001',
      labels: { en: { value: 'Living Witness' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [
          {
            mainsnak: strVal('Living Witness'),
            qualifiers: { P18: [itemVal('Q8101')] },
            references: refP6('Q8201'),
          },
        ],
      },
    },
    // Q8002: Young Child (1930 census + Age 3 -> born ~1927 >= 1926 -> WITHHELD under 1926)
    {
      type: 'item',
      id: 'Q8002',
      labels: { en: { value: 'Young Child' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [
          {
            mainsnak: strVal('Young Child'),
            qualifiers: { P18: [itemVal('Q8102')] },
            references: refP6('Q8202'),
          },
        ],
        P42: [
          {
            mainsnak: itemVal('Q41003'),
            qualifiers: { P18: [itemVal('Q8102')] },
            references: refP6('Q8202'),
          },
        ],
      },
    },
    // Q8003: Deceased Veteran (died in 1940 in BVIB, P30=Q148 Death -> KEPT! Links to withheld Q8001 & Q8002 MUST BE SCRUBBED!)
    {
      type: 'item',
      id: 'Q8003',
      labels: { en: { value: 'Samuel Veteran' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [
          {
            mainsnak: strVal('Samuel Veteran'),
            qualifiers: { P18: [itemVal('Q8103')] },
            references: refP6('Q8202'),
          },
        ],
        P39: [
          {
            mainsnak: itemVal('Q456'),
            qualifiers: { P40: [itemVal('Q8002'), itemVal('Q8004')], P18: [itemVal('Q8103')] },
            references: refP6('Q8202'),
          },
        ],
        P38: [{ mainsnak: itemVal('Q8001'), references: refP6('Q8202') }],
      },
    },
    // Q8004: Older Child (1930 census + Age 10 -> born ~1920 < 1926 -> KEPT!)
    {
      type: 'item',
      id: 'Q8004',
      labels: { en: { value: 'Older Child' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [
          {
            mainsnak: strVal('Older Child'),
            qualifiers: { P18: [itemVal('Q8102')] },
            references: refP6('Q8202'),
          },
        ],
        P42: [
          {
            mainsnak: itemVal('Q41010'),
            qualifiers: { P18: [itemVal('Q8102')] },
            references: refP6('Q8202'),
          },
        ],
      },
    },
    // Q8005: PreCutoff Birth (Birth 1890 + 1935 event -> KEPT!)
    {
      type: 'item',
      id: 'Q8005',
      labels: { en: { value: 'Clara Born1890' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [
          {
            mainsnak: strVal('Clara Born1890'),
            qualifiers: { P18: [itemVal('Q8104'), itemVal('Q8101')] },
            references: refP6('Q8201'),
          },
        ],
      },
    },
    // Q8006: Post-cutoff via P63 (endsAt = 1932) only -> WITHHELD under 1926!
    {
      type: 'item',
      id: 'Q8006',
      labels: { en: { value: 'EndsAt PostCutoff' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P20: [
          {
            mainsnak: strVal('EndsAt PostCutoff'),
            qualifiers: { P18: [itemVal('Q8105')] },
            references: refP6('Q8201'),
          },
        ],
      },
    },
    // Q8007: Grandparent/Employer P39+P40 vocab + CC0 licensed provenance + P52/P69 bounds
    {
      type: 'item',
      id: 'Q8007',
      labels: { en: { value: 'Thomas Elder' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q410') }],
        P73: [{ mainsnak: strVal('Thomas'), references: refP6('Q7091') }],
        P72: [{ mainsnak: strVal('Elder'), references: refP6('Q7091') }],
        P39: [
          {
            mainsnak: itemVal('Q469'),
            qualifiers: { P40: [itemVal('Q9452')], P18: [itemVal('Q8106')] },
            references: refP6('Q7091'),
          },
          {
            mainsnak: itemVal('Q218'),
            qualifiers: { P40: [itemVal('Q1533')], P18: [itemVal('Q8106')] },
            references: refP6('Q7091'),
          },
        ],
      },
    },

    // --- Events (Q238), appearing AFTER Persons ---
    {
      type: 'item',
      id: 'Q1322',
      labels: { en: { value: 'Inventory of Antonio in 1804' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q238') }],
        P30: [{ mainsnak: itemVal('Q250') }],
        P28: [{ mainsnak: timeVal('+1804-01-01T00:00:00Z', 9) }],
        P27: [{ mainsnak: itemVal('Q1255') }],
        P29: largeP29,
      },
    },
    {
      type: 'item',
      id: 'Q10152',
      labels: { en: { value: 'Eléonore Voyage' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q238') }],
        P30: [{ mainsnak: itemVal('Q146') }],
        P28: [{ mainsnak: timeVal('+1824-05-16T00:00:00Z', 11) }],
        P27: [{ mainsnak: itemVal('Q9959') }],
        P66: [{ mainsnak: strVal('Captured and condemned at Sierra Leone.') }],
        P29: largeP29,
      },
    },
    {
      type: 'item',
      id: 'Q7020',
      labels: { en: { value: 'Cyclic Place Event' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q238') }],
        P28: [{ mainsnak: timeVal('+1815-03-00T00:00:00Z', 10) }],
        P27: [{ mainsnak: itemVal('Q7001') }],
      },
    },
    {
      type: 'item',
      id: 'Q857146',
      labels: { en: { value: 'Undated TTIF Event' } },
      claims: { P1: [{ mainsnak: itemVal('Q238') }] },
    },
    {
      type: 'item',
      id: 'Q8101',
      labels: { en: { value: 'CSI Dixie Inquest 1935' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q238') }],
        P30: [{ mainsnak: itemVal('Q310') }],
        P28: [{ mainsnak: timeVal('+1935-06-12T00:00:00Z', 11) }],
      },
    },
    {
      type: 'item',
      id: 'Q8102',
      labels: { en: { value: 'Census 1930' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q238') }],
        P30: [{ mainsnak: itemVal('Q310') }],
        P28: [{ mainsnak: timeVal('+1930-04-01T00:00:00Z', 11) }],
      },
    },
    {
      type: 'item',
      id: 'Q8103',
      labels: { en: { value: 'Death of Samuel Veteran' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q238') }],
        P30: [{ mainsnak: itemVal('Q148') }],
        P28: [{ mainsnak: timeVal('+1940-02-14T00:00:00Z', 11) }],
      },
    },
    {
      type: 'item',
      id: 'Q8104',
      labels: { en: { value: 'Birth of Clara' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q238') }],
        P30: [{ mainsnak: itemVal('Q147') }],
        P28: [{ mainsnak: timeVal('+1890-07-04T00:00:00Z', 11) }],
      },
    },
    {
      type: 'item',
      id: 'Q8105',
      labels: { en: { value: 'Range Ending 1932' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q238') }],
        P63: [{ mainsnak: timeVal('+1932-00-00T00:00:00Z', 9) }],
      },
    },
    {
      type: 'item',
      id: 'Q8106',
      labels: { en: { value: 'Bounded Event 1840-1850' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q238') }],
        P52: [{ mainsnak: timeVal('+1840-00-00T00:00:00Z', 9) }],
        P69: [{ mainsnak: timeVal('+1850-00-00T00:00:00Z', 9) }],
      },
    },

    // --- Places (Q301): 4-level P7 chain + cycle guard pair ---
    {
      type: 'item',
      id: 'Q1255',
      labels: { en: { value: 'Plantation of Garces' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q301') }],
        P7: [{ mainsnak: itemVal('Q1216') }],
      },
    },
    {
      type: 'item',
      id: 'Q1216',
      labels: { en: { value: 'Alcântara' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q301') }],
        P7: [{ mainsnak: itemVal('Q1210') }],
      },
    },
    {
      type: 'item',
      id: 'Q1210',
      labels: { en: { value: 'Maranhão' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q301') }],
        P7: [{ mainsnak: itemVal('Q292') }],
      },
    },
    {
      type: 'item',
      id: 'Q292',
      labels: { en: { value: 'Brazil' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q301') }],
        P9: [{ mainsnak: strVal('BR') }],
      },
    },
    {
      type: 'item',
      id: 'Q1467',
      labels: { en: { value: 'Luanda' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q301') }],
        P9: [{ mainsnak: strVal('AO') }],
      },
    },
    {
      type: 'item',
      id: 'Q9959',
      labels: { en: { value: 'Freetown' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q301') }],
        P9: [{ mainsnak: strVal('SL') }],
      },
    },
    // Deliberate P7 cycle to prove cycle guard terminates cleanly
    {
      type: 'item',
      id: 'Q7001',
      labels: { en: { value: 'Loop Parish' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q301') }],
        P7: [{ mainsnak: itemVal('Q7002') }],
      },
    },
    {
      type: 'item',
      id: 'Q7002',
      labels: { en: { value: 'Loop County' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q301') }],
        P7: [{ mainsnak: itemVal('Q7001') }],
      },
    },

    // --- Provenance Sources (Q67), all with P15=Q78 (CC BY 4.0) and large P25 dropped ---
    {
      type: 'item',
      id: 'Q1209',
      labels: { en: { value: 'Maranhão Plantation Inventories' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q67') }],
        P15: [{ mainsnak: itemVal('Q78') }],
        P16: [{ mainsnak: itemVal('Q11585') }],
        P26: [{ mainsnak: strVal('Arquivo Judiciário do Estado do Maranhão') }],
        P25: largeP25,
      },
    },
    {
      type: 'item',
      id: 'Q9868',
      labels: { en: { value: 'British Library, Additional Manuscripts' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q67') }],
        P15: [{ mainsnak: itemVal('Q78') }],
        P16: [{ mainsnak: itemVal('Q9866') }],
        P21: [{ mainsnak: strVal('https://slavevoyages.org/') }],
        P25: largeP25,
      },
    },
    {
      type: 'item',
      id: 'Q811255',
      labels: { en: { value: 'Take Them In Families Provenance' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q67') }],
        P15: [{ mainsnak: itemVal('Q78') }],
        P16: [{ mainsnak: itemVal('Q8300') }],
      },
    },
    {
      type: 'item',
      id: 'Q8201',
      labels: { en: { value: 'CSI Dixie Provenance' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q67') }],
        P15: [{ mainsnak: itemVal('Q78') }],
        P16: [{ mainsnak: itemVal('Q8301') }],
      },
    },
    {
      type: 'item',
      id: 'Q8202',
      labels: { en: { value: 'Black Virginians in Blue Provenance' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q67') }],
        P15: [{ mainsnak: itemVal('Q78') }],
        P16: [{ mainsnak: itemVal('Q8302') }],
      },
    },
    {
      type: 'item',
      id: 'Q7090',
      labels: { en: { value: 'Mortality in the South Provenance' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q67') }],
        P15: [{ mainsnak: itemVal('Q78') }],
        P16: [{ mainsnak: itemVal('Q7095') }],
      },
    },
    {
      type: 'item',
      id: 'Q7092',
      labels: { en: { value: 'CC0 1.0' } },
      claims: { P1: [{ mainsnak: itemVal('Q433') }] },
    },
    {
      type: 'item',
      id: 'Q7091',
      labels: { en: { value: 'CC0 Public Domain Source' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q67') }],
        P15: [{ mainsnak: itemVal('Q7092') }],
        P16: [{ mainsnak: itemVal('Q11585') }],
      },
    },

    // --- Projects (Q172) ---
    {
      type: 'item',
      id: 'Q11585',
      labels: { en: { value: 'Maranhao Inventories Slave Database' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q172') }],
        P82: [{ mainsnak: timeVal('+1840-00-00T00:00:00Z', 9) }],
        P63: [{ mainsnak: timeVal('+1864-00-00T00:00:00Z', 9) }],
        P83: [
          {
            mainsnak: strVal('Journal of Slavery and Data Preservation Data Article'),
            qualifiers: { P12: [strVal('https://doi.org/10.25335/wph8-v295')] },
          },
        ],
      },
    },
    {
      type: 'item',
      id: 'Q9866',
      labels: { en: { value: 'SlaveVoyages' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q172') }],
        P82: [{ mainsnak: timeVal('+1587-00-00T00:00:00Z', 9) }],
        P63: [{ mainsnak: timeVal('+1864-00-00T00:00:00Z', 9) }],
        P83: [
          {
            mainsnak: strVal('Journal of Slavery and Data Preservation Data Article'),
            qualifiers: { P12: [strVal('https://doi.org/10.25971/R9H6-QX59')] },
          },
        ],
      },
    },
    {
      type: 'item',
      id: 'Q8300',
      labels: { en: { value: 'Take Them In Families' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q172') }],
        P82: [{ mainsnak: timeVal('+1823-00-00T00:00:00Z', 9) }],
        P63: [{ mainsnak: timeVal('+1951-00-00T00:00:00Z', 9) }],
      },
    },
    {
      type: 'item',
      id: 'Q8301',
      labels: { en: { value: 'CSI Dixie' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q172') }],
        P82: [{ mainsnak: timeVal('+1728-00-00T00:00:00Z', 9) }],
        P63: [{ mainsnak: timeVal('+1957-00-00T00:00:00Z', 9) }],
      },
    },
    {
      type: 'item',
      id: 'Q8302',
      labels: { en: { value: 'Black Virginians in Blue' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q172') }],
        P82: [{ mainsnak: timeVal('+1800-00-00T00:00:00Z', 9) }],
        P63: [{ mainsnak: timeVal('+1940-00-00T00:00:00Z', 9) }],
      },
    },
    {
      type: 'item',
      id: 'Q7095',
      labels: { en: { value: 'Mortality in the South' } },
      claims: {
        P1: [{ mainsnak: itemVal('Q172') }],
        P82: [{ mainsnak: timeVal('+1850-00-00T00:00:00Z', 9) }],
      },
    },
  ];
}

function encodeDumpGz(entities: readonly WikibaseEntity[]): { bytes: Buffer; file: MirrorFile } {
  const lines = entities.map((e, i) => `${JSON.stringify(e)}${i < entities.length - 1 ? ',' : ''}`);
  const payload = `[\n${lines.join('\n')}\n]\n`;
  const bytes = gzipSync(Buffer.from(payload, 'utf8'));
  const md5 = createHash('md5').update(bytes).digest('hex');
  const file: MirrorFile = {
    source: 'enslaved_org',
    item: 'https://manta.matrix.msu.edu/msumatrix/public/exports/wikibase/2bde7b5b/',
    page: 'https://enslaved.org/data/',
    name: 'latest.wikibase.dump.json.gz',
    date: '2026-03-31',
    bytes: bytes.length,
    md5,
    // Layout is passed through untouched by enslavedHook.createSync
    layout: 'african_names',
  };
  return { bytes, file };
}

function stubDumpFetch(bytes: Buffer) {
  const calls: string[] = [];
  const fetchMock = vi.fn((url: URL) => {
    calls.push(url.href);
    // Stream in small chunks to exercise multi-chunk gunzip + line framing boundaries
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunkSize = 257;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          controller.enqueue(bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
        }
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

const ftsPhrase = (field: string, value: string) =>
  nameTokens(value)
    .map((t) => `${field} : "${t}"`)
    .join(' AND ');

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'genealogy-enslaved-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('enslaved_org metadata & exports', () => {
  it('exposes verified Manta file identity, descriptor, traits, and registration flags', () => {
    expect(enslavedSource.id).toBe('enslaved_org');
    expect(enslavedSource.access).toBe('mirror');
    expect(enslavedSource.kind).toBe('enslaved and archival person');
    expect(enslavedSource.as_of).toBe('2026-03-31');
    expect(enslavedSource.source_rows).toBe(731_482);
    expect(enslavedSource.country).toContain('US');
    expect(enslavedSource.country).toContain('BR');
    expect(enslavedSource.country).toContain('GB');
    expect(enslavedTraits).toMatchObject({
      pageLimit: 500,
      group: 'other',
      window: 'lifetime',
      historical: false,
    });
    expect(enslavedProtected).toBe(true);
    expect(enslavedSeveralPlaces).toBe(true);
    expect(enslavedFiles[0]).toMatchObject({
      source: 'enslaved_org',
      name: 'latest.wikibase.dump.json.gz',
      date: '2026-03-31',
      bytes: 464_379_438,
      md5: '83bad92f926b2388e4707fd2ef43235d',
    });
  });
});

describe('enslaved_org two-pass sync, projection, privacy, and queries', () => {
  it('runs 2-pass sync under cutoff=1926, resolves P39+P40/direct links, P7 hierarchy, SlaveVoyages overlap, and scrubs withheld persons', async () => {
    const entities = buildFixtureEntities();
    const { bytes, file } = encodeDumpGz(entities);
    const { calls } = stubDumpFetch(bytes);

    const dir = await makeTempDir();
    const dbPath = join(dir, 'enslaved_org.sqlite');
    const store = sourceStore(dbPath);
    try {
      const sync = enslavedHook.createSync!({
        auxiliaryFiles: [],
        cutoff: 1926,
        descriptor: enslavedSource,
        files: [file],
        store,
      });
      const mirror = defineMirror({ name: 'enslaved_org', store, sync });
      await mirror.runSync({ mode: 'init', signal: new AbortController().signal });

      // Two streaming passes over HTTPS, zero raw dumps written to disk
      expect(calls).toHaveLength(2);
      const stats = verifiedFileStats((await store.readState()).checkpoint);
      // 16 total Person entities; 4 withheld (Q125, Q8001, Q8002, Q8006 P63>=1926) => 12 accepted
      expect(stats).toEqual([{ input: 16, accepted: 12 }]);
      expect(await store.count()).toBe(12);
      await verifyStore(store, 'enslaved_org', 12, true);
    } finally {
      await store.close();
    }

    // Withheld person names & QIDs must NOT appear anywhere in the built SQLite file bytes
    const rawDb = await readFile(dbPath);
    for (const marker of [
      'George Hay',
      'Living Witness',
      'Young Child',
      'EndsAt PostCutoff',
      'Q125',
      'Q8001',
      'Q8002',
      'Q8006',
    ]) {
      expect(rawDb.includes(Buffer.from(marker, 'utf8')), `withheld marker ${marker}`).toBe(false);
    }

    // 1. Single-word name ("Catherina") matches BOTH first_name and last_name via executeSearchQuery AND subprocess readMirrorRows
    const byFirst = executeSearchQuery({
      path: dbPath,
      match: ftsPhrase('first_name', 'Catherina'),
      limit: 10,
      offset: 0,
    });
    const byLast = await readMirrorRows(
      {
        path: dbPath,
        match: ftsPhrase('last_name', 'Catherina'),
        limit: 10,
        offset: 0,
      },
      new AbortController().signal,
    );
    expect(byFirst.total).toBe(1);
    expect(byLast.total).toBe(1);

    const catherina = recordSchema.parse(JSON.parse(byLast.rows[0]!.body));
    expect(catherina).toMatchObject({
      record_type: 'enslaved and archival person',
      persons: [{ name: 'Catherina', role: 'enslaved person' }],
      event_date: { raw: '1804', year: 1804 },
      event_place: 'Plantation of Garces, Alcântara, Maranhão, Brazil',
      url: 'https://enslaved.org/record/person/Q2024',
      details: {
        qid: 'Q2024',
        sex: 'Female',
        status: 'Enslaved Person',
        roles: ['Enslaved Person'],
        occupation: 'Agriculture, Husbandry, and Forestry',
        race_or_color: 'Preta',
        age: { years: 30, category: 'Adult', label: 'Age 30' },
        origin: { descriptor: 'Angola', place: 'Luanda' },
        dataset: 'Maranhao Inventories Slave Database',
        dataset_doi: 'https://doi.org/10.25335/wph8-v295',
        license: 'CC BY 4.0',
        relationships: [
          {
            relation: 'enslaver or owner',
            name: 'Antonio',
            qid: 'Q9452',
            url: 'https://enslaved.org/record/person/Q9452',
          },
        ],
      },
    });
    expect(catherina.details.overlaps_source).toBeUndefined();
    expect(
      enslavedHook.extraNotices!({ source: 'enslaved_org', limit: 10, offset: 0 }, [catherina]),
    ).toEqual([]);

    // Content[] / formatData parity check
    const formatted = formatData(catherina)[0]?.text ?? '';
    expect(formatted).toContain('Plantation of Garces, Alcântara, Maranhão, Brazil');
    expect(formatted).toContain('https://enslaved.org/record/person/Q2024');
    expect(formatted).toContain('https://doi.org/10.25335/wph8-v295');

    // 2. Inverse P39+P40 directionality + direct P41 dedup + enslaver role preserved (Antonio)
    const antonioRes = executeSearchQuery({
      path: dbPath,
      match: ftsPhrase('last_name', 'Antonio'),
      limit: 10,
      offset: 0,
    });
    expect(antonioRes.total).toBe(1);
    const antonio = recordSchema.parse(JSON.parse(antonioRes.rows[0]!.body));
    expect(antonio.persons).toEqual([{ name: 'Antonio', role: 'enslaver or owner' }]);
    expect(antonio.details.roles).toEqual(['Owner', 'Estate Proprietor']);
    expect(antonio.details.relationships).toEqual([
      {
        relation: 'enslaved person',
        name: 'Catherina',
        qid: 'Q2024',
        url: 'https://enslaved.org/record/person/Q2024',
      },
    ]);

    // 3. Family links via P39+P40 (Maria) AND direct P43/P37/P44/P48/P67/P68 (Reinaldo, Maria)
    const maria = recordSchema.parse(
      JSON.parse(
        executeSearchQuery({
          path: dbPath,
          match: ftsPhrase('first_name', 'Maria'),
          limit: 10,
          offset: 0,
        }).rows[0]!.body,
      ),
    );
    expect(maria.details.relationships).toEqual([
      {
        relation: 'spouse',
        name: 'Valentim',
        qid: 'Q1533',
        url: 'https://enslaved.org/record/person/Q1533',
      },
      {
        relation: 'child',
        name: 'Reinaldo',
        qid: 'Q1535',
        url: 'https://enslaved.org/record/person/Q1535',
      },
      {
        relation: 'sibling',
        name: 'Catherina',
        qid: 'Q2024',
        url: 'https://enslaved.org/record/person/Q2024',
      },
      {
        relation: 'godparent',
        name: 'Antonio',
        qid: 'Q9452',
        url: 'https://enslaved.org/record/person/Q9452',
      },
    ]);

    const reinaldo = recordSchema.parse(
      JSON.parse(
        executeSearchQuery({
          path: dbPath,
          match: ftsPhrase('first_name', 'Reinaldo'),
          limit: 10,
          offset: 0,
        }).rows[0]!.body,
      ),
    );
    expect(reinaldo.details.relationships).toEqual([
      {
        relation: 'parent',
        name: 'Maria',
        qid: 'Q1534',
        url: 'https://enslaved.org/record/person/Q1534',
      },
      {
        relation: 'spouse',
        name: 'Valentim',
        qid: 'Q1533',
        url: 'https://enslaved.org/record/person/Q1533',
      },
      {
        relation: 'enslaver or owner',
        name: 'Antonio',
        qid: 'Q9452',
        url: 'https://enslaved.org/record/person/Q9452',
      },
      {
        relation: 'godchild',
        name: 'Catherina',
        qid: 'Q2024',
        url: 'https://enslaved.org/record/person/Q2024',
      },
    ]);

    // 4. Multi-level P7 place hierarchy search (every ancestor level + P9 ISO code + origin P47/P46 + cycle termination)
    for (const term of [
      'Plantation of Garces',
      'Alcântara',
      'Maranhão',
      'Brazil',
      'BR',
      'Luanda',
      'Angola',
    ]) {
      const placeHits = executeSearchQuery({
        path: dbPath,
        match: `${ftsPhrase('first_name', 'Catherina')} AND place : "${nameTokens(term).join(' ')}"`,
        limit: 10,
        offset: 0,
      });
      expect(placeHits.total, `place term ${term}`).toBe(1);
    }
    const cyclic = executeSearchQuery({
      path: dbPath,
      match: `${ftsPhrase('last_name', 'de la Croix')} AND place : "${nameTokens('Loop County').join(' ')}"`,
      limit: 10,
      offset: 0,
    });
    expect(cyclic.total).toBe(1);
    expect(recordSchema.parse(JSON.parse(cyclic.rows[0]!.body)).event_place).toBe(
      'Loop Parish, Loop County',
    );

    // 5. SlaveVoyages overlap (#69) + alternate name P71 + extraNotices
    const svRes = executeSearchQuery({
      path: dbPath,
      match: ftsPhrase('last_name', 'Cuffee'),
      limit: 10,
      offset: 0,
    });
    expect(svRes.total).toBe(1);
    const kofi = recordSchema.parse(JSON.parse(svRes.rows[0]!.body));
    expect(kofi.persons).toEqual([{ name: 'Kofi', role: 'enslaved person' }]);
    expect(kofi.details.alternate_names).toEqual(['Cuffee']);
    expect(kofi.details.overlaps_source).toBe('african_names');
    expect(kofi.details.dataset).toBe('SlaveVoyages');
    expect(kofi.details.dataset_doi).toBe('https://doi.org/10.25971/R9H6-QX59');
    const notices = enslavedHook.extraNotices!(
      { source: 'enslaved_org', last_name: 'Cuffee', limit: 10, offset: 0 },
      [kofi],
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('african_names');

    // 6. Privacy outcomes: kept post-cutoff deceased/pre-cutoff-birth/age-proved/Mortality-in-South persons + scrubbed links
    const vetRes = executeSearchQuery({
      path: dbPath,
      match: ftsPhrase('last_name', 'Veteran'),
      limit: 10,
      offset: 0,
    });
    expect(vetRes.total).toBe(1);
    const vet: GenealogyRecord = recordSchema.parse(JSON.parse(vetRes.rows[0]!.body));
    expect(vet.event_date).toEqual({ raw: '1940-02-14', year: 1940, month: 2, day: 14 });
    // Withheld Q8001 (direct P38) and Q8002 (P39+P40) were scrubbed; kept Q8004 (Age 10 in 1930) remains!
    expect(vet.details.relationships).toEqual([
      {
        relation: 'child',
        name: 'Older Child',
        qid: 'Q8004',
        url: 'https://enslaved.org/record/person/Q8004',
      },
    ]);

    expect(
      executeSearchQuery({
        path: dbPath,
        match: ftsPhrase('first_name', 'Clara'),
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);
    expect(
      executeSearchQuery({
        path: dbPath,
        match: ftsPhrase('first_name', 'Hannah'),
        limit: 10,
        offset: 0,
      }).total,
    ).toBe(1);

    // CC0 source + explicit P73/P72 + grandparent/employer P39+P40 + P52/P69 event date bounds
    const elderRes = executeSearchQuery({
      path: dbPath,
      match: `${ftsPhrase('first_name', 'Thomas')} AND ${ftsPhrase('last_name', 'Elder')}`,
      limit: 10,
      offset: 0,
    });
    expect(elderRes.total).toBe(1);
    const elder = recordSchema.parse(JSON.parse(elderRes.rows[0]!.body));
    expect(elder.event_date).toEqual({ raw: '1840', year: 1840, status: 'after' });
    expect(elder.details.license).toBe('CC0 1.0');
    expect(elder.details.relationships).toEqual([
      {
        relation: 'grandparent',
        name: 'Antonio',
        qid: 'Q9452',
        url: 'https://enslaved.org/record/person/Q9452',
      },
      {
        relation: 'employer',
        name: 'Valentim',
        qid: 'Q1533',
        url: 'https://enslaved.org/record/person/Q1533',
      },
    ]);

    // 7. Boundary checks: empty match & offset past end
    expect(
      executeSearchQuery({
        path: dbPath,
        match: ftsPhrase('last_name', 'Nonexistent'),
        limit: 10,
        offset: 0,
      }),
    ).toEqual({ total: 0, rows: [] });
    expect(
      executeSearchQuery({
        path: dbPath,
        match: ftsPhrase('first_name', 'Catherina'),
        limit: 10,
        offset: 5,
      }),
    ).toEqual({ total: 1, rows: [] });
  }, 15_000);

  it('keeps post-cutoff persons when cutoff is undefined (unprotected local opt-out)', async () => {
    const { bytes, file } = encodeDumpGz(buildFixtureEntities());
    stubDumpFetch(bytes);
    const dir = await makeTempDir();
    const store = sourceStore(join(dir, 'enslaved_unprotected.sqlite'));
    try {
      const sync = enslavedHook.createSync!({
        auxiliaryFiles: [],
        cutoff: undefined,
        descriptor: enslavedSource,
        files: [file],
        store,
      });
      await defineMirror({ name: 'enslaved_org', store, sync }).runSync({
        mode: 'init',
        signal: new AbortController().signal,
      });
      expect(await store.count()).toBe(16);
    } finally {
      await store.close();
    }
  });

  it('rejects restrictive P15 license and unlicensed person provenance with SourceIdentityError', async () => {
    // Case A: Restrictive CC BY-NC 4.0 license on Q67
    const restrictiveEntities: WikibaseEntity[] = [
      ...coreSchemaEntities(),
      {
        type: 'item',
        id: 'Q999',
        labels: { en: { value: 'CC BY-NC 4.0' } },
        claims: { P1: [{ mainsnak: itemVal('Q433') }] },
      },
      {
        type: 'item',
        id: 'Q1209',
        labels: { en: { value: 'Restricted Source' } },
        claims: { P1: [{ mainsnak: itemVal('Q67') }], P15: [{ mainsnak: itemVal('Q999') }] },
      },
    ];
    const restrictive = encodeDumpGz(restrictiveEntities);
    stubDumpFetch(restrictive.bytes);
    const dir = await makeTempDir();
    const storeA = sourceStore(join(dir, 'restrictive.sqlite'));
    try {
      const sync = enslavedHook.createSync!({
        auxiliaryFiles: [],
        cutoff: 1926,
        descriptor: enslavedSource,
        files: [restrictive.file],
        store: storeA,
      });
      await expect(
        defineMirror({ name: 'enslaved_org', store: storeA, sync }).runSync({
          mode: 'init',
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(SourceIdentityError);
    } finally {
      await storeA.close();
    }

    // Case B: Unlicensed Q67 referenced by a Person
    const unlicensedEntities: WikibaseEntity[] = [
      ...coreSchemaEntities(),
      {
        type: 'item',
        id: 'Q500',
        labels: { en: { value: 'Unlicensed Person' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q410') }],
          P20: [{ mainsnak: strVal('Unlicensed Person'), references: refP6('Q501') }],
        },
      },
      {
        type: 'item',
        id: 'Q501',
        labels: { en: { value: 'Source Without P15' } },
        claims: { P1: [{ mainsnak: itemVal('Q67') }] },
      },
    ];
    const unlicensed = encodeDumpGz(unlicensedEntities);
    stubDumpFetch(unlicensed.bytes);
    const storeB = sourceStore(join(dir, 'unlicensed.sqlite'));
    try {
      const sync = enslavedHook.createSync!({
        auxiliaryFiles: [],
        cutoff: 1926,
        descriptor: enslavedSource,
        files: [unlicensed.file],
        store: storeB,
      });
      await expect(
        defineMirror({ name: 'enslaved_org', store: storeB, sync }).runSync({
          mode: 'init',
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(SourceIdentityError);
    } finally {
      await storeB.close();
    }
  });

  it('rejects core Wikibase ID drift and mid-build Pass 2 byte changes with SourceIdentityError', async () => {
    const dir = await makeTempDir();
    // Case A: Drifted Q410 label, drifted P28 datatype, and missing core property P39
    const driftCases: Array<[string, WikibaseEntity[]]> = [
      [
        'drifted Q410 label',
        coreSchemaEntities().map((e) =>
          e.id === 'Q410' ? { ...e, labels: { en: { value: 'Organization' } } } : e,
        ),
      ],
      [
        'drifted P28 datatype',
        coreSchemaEntities().map((e) => (e.id === 'P28' ? { ...e, datatype: 'string' } : e)),
      ],
      ['missing P39 property', coreSchemaEntities().filter((e) => e.id !== 'P39')],
    ];
    for (const [label, entities] of driftCases) {
      const driftedDump = encodeDumpGz(entities);
      stubDumpFetch(driftedDump.bytes);
      const storeA = sourceStore(join(dir, `${label.replaceAll(' ', '-')}.sqlite`));
      try {
        const sync = enslavedHook.createSync!({
          auxiliaryFiles: [],
          cutoff: 1926,
          descriptor: enslavedSource,
          files: [driftedDump.file],
          store: storeA,
        });
        await expect(
          defineMirror({ name: 'enslaved_org', store: storeA, sync }).runSync({
            mode: 'init',
            signal: new AbortController().signal,
          }),
          label,
        ).rejects.toThrow(SourceIdentityError);
      } finally {
        await storeA.close();
      }
    }

    // Case B: Pass 2 returns mutated dump bytes -> fails exact MD5/bytes verification
    const validEntities = buildFixtureEntities();
    const pass1Dump = encodeDumpGz(validEntities);
    const mutatedDump = encodeDumpGz([
      ...validEntities,
      { type: 'item', id: 'Q999999', labels: { en: { value: 'Extra' } } },
    ]);
    let callNum = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        callNum++;
        return new Response(callNum === 1 ? pass1Dump.bytes : mutatedDump.bytes, { status: 200 });
      }),
    );
    const storeB = sourceStore(join(dir, 'mutated-pass2.sqlite'));
    try {
      const sync = enslavedHook.createSync!({
        auxiliaryFiles: [],
        cutoff: 1926,
        descriptor: enslavedSource,
        files: [pass1Dump.file],
        store: storeB,
      });
      await expect(
        defineMirror({ name: 'enslaved_org', store: storeB, sync }).runSync({
          mode: 'init',
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(SourceIdentityError);
    } finally {
      await storeB.close();
    }
  });

  it('withholds persons whose only pre-cutoff birth or age-reference bound is occursAfter (P52) while keeping exact/upper-bound pre-cutoff births (#70)', async () => {
    const entities: WikibaseEntity[] = [
      ...coreSchemaEntities(),
      { type: 'item', id: 'Q147', labels: { en: { value: 'Birth' } } },
      { type: 'item', id: 'Q148', labels: { en: { value: 'Death' } } },
      { type: 'item', id: 'Q310', labels: { en: { value: 'Census' } } },
      { type: 'item', id: 'Q456', labels: { en: { value: 'Child' } } },
      {
        type: 'item',
        id: 'Q41010',
        labels: { en: { value: 'Age 10' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q424') }],
          P3: [{ mainsnak: qtyVal('+10') }],
        },
      },
      {
        type: 'item',
        id: 'Q41020',
        labels: { en: { value: 'Age 20' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q424') }],
          P3: [{ mainsnak: qtyVal('+20') }],
        },
      },
      // Q9001: Birth occursAfter=1920 + occursBefore=1935 -> potentially born 1926..1934 -> WITHHELD!
      {
        type: 'item',
        id: 'Q9001',
        labels: { en: { value: 'LowerBound RangedBirth' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q410') }],
          P20: [
            {
              mainsnak: strVal('LowerBound RangedBirth'),
              qualifiers: { P18: [itemVal('Q9101')] },
              references: refP6('Q9201'),
            },
          ],
        },
      },
      // Q9002: Birth occursAfter=1920 ONLY (no upper bound) in post-cutoff project -> WITHHELD!
      {
        type: 'item',
        id: 'Q9002',
        labels: { en: { value: 'LowerBound OpenBirth' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q410') }],
          P20: [
            {
              mainsnak: strVal('LowerBound OpenBirth'),
              qualifiers: { P18: [itemVal('Q9102')] },
              references: refP6('Q9201'),
            },
          ],
        },
      },
      // Q9003: Exact birth P28=+1920 + 1935 event -> KEPT!
      {
        type: 'item',
        id: 'Q9003',
        labels: { en: { value: 'Exact PreCutoffBirth' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q410') }],
          P20: [
            {
              mainsnak: strVal('Exact PreCutoffBirth'),
              qualifiers: { P18: [itemVal('Q9103'), itemVal('Q9109')] },
              references: refP6('Q9201'),
            },
          ],
        },
      },
      // Q9004: Upper-bound birth P69=+1925 (+ P52=+1918) + 1935 event -> KEPT!
      {
        type: 'item',
        id: 'Q9004',
        labels: { en: { value: 'UpperBound PreCutoffBirth' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q410') }],
          P20: [
            {
              mainsnak: strVal('UpperBound PreCutoffBirth'),
              qualifiers: { P18: [itemVal('Q9104'), itemVal('Q9109')] },
              references: refP6('Q9201'),
            },
          ],
        },
      },
      // Q9005: Deceased relative linking to withheld Q9001/Q9002 and kept Q9003/Q9004 -> Q9001/Q9002 MUST BE SCRUBBED!
      {
        type: 'item',
        id: 'Q9005',
        labels: { en: { value: 'Deceased Relative' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q410') }],
          P20: [
            {
              mainsnak: strVal('Deceased Relative'),
              qualifiers: { P18: [itemVal('Q9105')] },
              references: refP6('Q9201'),
            },
          ],
          P39: [
            {
              mainsnak: itemVal('Q456'),
              qualifiers: {
                P40: [itemVal('Q9001'), itemVal('Q9003'), itemVal('Q9004')],
                P18: [itemVal('Q9105')],
              },
              references: refP6('Q9201'),
            },
          ],
          P38: [{ mainsnak: itemVal('Q9002'), references: refP6('Q9201') }],
        },
      },
      // Q9006: Age 10 at event with ONLY occursAfter=1930 (unbounded above!) -> WITHHELD!
      {
        type: 'item',
        id: 'Q9006',
        labels: { en: { value: 'LowerBound AgeRef' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q410') }],
          P20: [
            {
              mainsnak: strVal('LowerBound AgeRef'),
              qualifiers: { P18: [itemVal('Q9106')] },
              references: refP6('Q9201'),
            },
          ],
          P42: [
            {
              mainsnak: itemVal('Q41010'),
              qualifiers: { P18: [itemVal('Q9106')] },
              references: refP6('Q9201'),
            },
          ],
        },
      },
      // Q9007: Age 20 at event with occursAfter=1930 and occursBefore=1940 -> 1940 - 20 = 1920 < 1926 -> KEPT!
      {
        type: 'item',
        id: 'Q9007',
        labels: { en: { value: 'UpperBound AgeRef' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q410') }],
          P20: [
            {
              mainsnak: strVal('UpperBound AgeRef'),
              qualifiers: { P18: [itemVal('Q9107')] },
              references: refP6('Q9201'),
            },
          ],
          P42: [
            {
              mainsnak: itemVal('Q41020'),
              qualifiers: { P18: [itemVal('Q9107')] },
              references: refP6('Q9201'),
            },
          ],
        },
      },
      // Q9008: Event with ONLY occursAfter=1840 in historical project ending 1864 -> KEPT!
      {
        type: 'item',
        id: 'Q9008',
        labels: { en: { value: 'Historical OpenLower' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q410') }],
          P20: [
            {
              mainsnak: strVal('Historical OpenLower'),
              qualifiers: { P18: [itemVal('Q9108')] },
              references: refP6('Q9202'),
            },
          ],
        },
      },
      // Events
      {
        type: 'item',
        id: 'Q9101',
        labels: { en: { value: 'Birth 1920-1935' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q238') }],
          P30: [{ mainsnak: itemVal('Q147') }],
          P52: [{ mainsnak: timeVal('+1920-00-00T00:00:00Z', 9) }],
          P69: [{ mainsnak: timeVal('+1935-00-00T00:00:00Z', 9) }],
        },
      },
      {
        type: 'item',
        id: 'Q9102',
        labels: { en: { value: 'Birth after 1920' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q238') }],
          P30: [{ mainsnak: itemVal('Q147') }],
          P52: [{ mainsnak: timeVal('+1920-00-00T00:00:00Z', 9) }],
        },
      },
      {
        type: 'item',
        id: 'Q9103',
        labels: { en: { value: 'Birth 1920' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q238') }],
          P30: [{ mainsnak: itemVal('Q147') }],
          P28: [{ mainsnak: timeVal('+1920-00-00T00:00:00Z', 9) }],
        },
      },
      {
        type: 'item',
        id: 'Q9104',
        labels: { en: { value: 'Birth 1918-1925' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q238') }],
          P30: [{ mainsnak: itemVal('Q147') }],
          P52: [{ mainsnak: timeVal('+1918-00-00T00:00:00Z', 9) }],
          P69: [{ mainsnak: timeVal('+1925-00-00T00:00:00Z', 9) }],
        },
      },
      {
        type: 'item',
        id: 'Q9105',
        labels: { en: { value: 'Death 1940' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q238') }],
          P30: [{ mainsnak: itemVal('Q148') }],
          P28: [{ mainsnak: timeVal('+1940-00-00T00:00:00Z', 9) }],
        },
      },
      {
        type: 'item',
        id: 'Q9106',
        labels: { en: { value: 'Census after 1930' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q238') }],
          P30: [{ mainsnak: itemVal('Q310') }],
          P52: [{ mainsnak: timeVal('+1930-00-00T00:00:00Z', 9) }],
        },
      },
      {
        type: 'item',
        id: 'Q9107',
        labels: { en: { value: 'Census 1930-1940' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q238') }],
          P30: [{ mainsnak: itemVal('Q310') }],
          P52: [{ mainsnak: timeVal('+1930-00-00T00:00:00Z', 9) }],
          P69: [{ mainsnak: timeVal('+1940-00-00T00:00:00Z', 9) }],
        },
      },
      {
        type: 'item',
        id: 'Q9108',
        labels: { en: { value: 'Historical event after 1840' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q238') }],
          P52: [{ mainsnak: timeVal('+1840-00-00T00:00:00Z', 9) }],
        },
      },
      {
        type: 'item',
        id: 'Q9109',
        labels: { en: { value: 'Census 1935' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q238') }],
          P30: [{ mainsnak: itemVal('Q310') }],
          P28: [{ mainsnak: timeVal('+1935-00-00T00:00:00Z', 9) }],
        },
      },
      // Provenance & projects
      {
        type: 'item',
        id: 'Q9201',
        labels: { en: { value: 'Post-Cutoff Source' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q67') }],
          P15: [{ mainsnak: itemVal('Q78') }],
          P16: [{ mainsnak: itemVal('Q9301') }],
        },
      },
      {
        type: 'item',
        id: 'Q9202',
        labels: { en: { value: 'Historical Source' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q67') }],
          P15: [{ mainsnak: itemVal('Q78') }],
          P16: [{ mainsnak: itemVal('Q9302') }],
        },
      },
      {
        type: 'item',
        id: 'Q9301',
        labels: { en: { value: 'CSI Dixie' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q172') }],
          P82: [{ mainsnak: timeVal('+1728-00-00T00:00:00Z', 9) }],
          P63: [{ mainsnak: timeVal('+1957-00-00T00:00:00Z', 9) }],
        },
      },
      {
        type: 'item',
        id: 'Q9302',
        labels: { en: { value: 'Historical Project' } },
        claims: {
          P1: [{ mainsnak: itemVal('Q172') }],
          P82: [{ mainsnak: timeVal('+1840-00-00T00:00:00Z', 9) }],
          P63: [{ mainsnak: timeVal('+1864-00-00T00:00:00Z', 9) }],
        },
      },
    ];

    const { bytes, file } = encodeDumpGz(entities);
    stubDumpFetch(bytes);
    const dir = await makeTempDir();
    const dbPath = join(dir, 'enslaved_p52.sqlite');
    const store = sourceStore(dbPath);
    try {
      const sync = enslavedHook.createSync!({
        auxiliaryFiles: [],
        cutoff: 1926,
        descriptor: enslavedSource,
        files: [file],
        store,
      });
      await defineMirror({ name: 'enslaved_org', store, sync }).runSync({
        mode: 'init',
        signal: new AbortController().signal,
      });
      // 8 total persons; 3 withheld (Q9001, Q9002, Q9006) -> 5 kept (Q9003, Q9004, Q9005, Q9007, Q9008).
      expect(await store.count()).toBe(5);
      await verifyStore(store, 'enslaved_org', 5, true);
    } finally {
      await store.close();
    }

    const rawDb = await readFile(dbPath);
    for (const marker of [
      'LowerBound RangedBirth',
      'LowerBound OpenBirth',
      'LowerBound AgeRef',
      'Q9001',
      'Q9002',
      'Q9006',
    ]) {
      expect(rawDb.includes(Buffer.from(marker, 'utf8')), `withheld ${marker}`).toBe(false);
    }

    const relHit = executeSearchQuery({
      path: dbPath,
      match: ftsPhrase('last_name', 'Relative'),
      limit: 10,
      offset: 0,
    });
    expect(relHit.total).toBe(1);
    const rel = recordSchema.parse(JSON.parse(relHit.rows[0]!.body));
    expect(rel.details.relationships).toEqual([
      {
        relation: 'child',
        name: 'Exact PreCutoffBirth',
        qid: 'Q9003',
        url: 'https://enslaved.org/record/person/Q9003',
      },
      {
        relation: 'child',
        name: 'UpperBound PreCutoffBirth',
        qid: 'Q9004',
        url: 'https://enslaved.org/record/person/Q9004',
      },
    ]);

    for (const keptSurname of ['PreCutoffBirth', 'AgeRef', 'OpenLower']) {
      expect(
        executeSearchQuery({
          path: dbPath,
          match: ftsPhrase('last_name', keptSurname),
          limit: 10,
          offset: 0,
        }).total,
        keptSurname,
      ).toBeGreaterThan(0);
    }
  });
});
