/**
 * @fileoverview Official pre-June-25-2011 SSA 3-digit area-number table and compact state-code lookup.
 * @module services/mirror/us-ssdi/ssa-areas
 */

interface StateEntry {
  readonly aliases: readonly string[];
  readonly code: number;
  readonly label: string;
}

/**
 * Compact 1-byte state/jurisdiction codes (`1..57`; `0` means omitted/unassigned/randomized).
 * Area `232` (shared by NC and WV by group number) and area `580` (shared by VI and PR) are kept
 * as explicit combined labels because group digits `[4..6)` are never inspected or retained.
 */
const stateCatalog: readonly StateEntry[] = [
  { code: 1, label: 'Alabama', aliases: ['AL'] },
  { code: 2, label: 'Alaska', aliases: ['AK'] },
  { code: 3, label: 'Arizona', aliases: ['AZ'] },
  { code: 4, label: 'Arkansas', aliases: ['AR'] },
  { code: 5, label: 'California', aliases: ['CA'] },
  { code: 6, label: 'Colorado', aliases: ['CO'] },
  { code: 7, label: 'Connecticut', aliases: ['CT'] },
  { code: 8, label: 'Delaware', aliases: ['DE'] },
  { code: 9, label: 'Florida', aliases: ['FL'] },
  { code: 10, label: 'Georgia', aliases: ['GA'] },
  { code: 11, label: 'Hawaii', aliases: ['HI'] },
  { code: 12, label: 'Idaho', aliases: ['ID'] },
  { code: 13, label: 'Illinois', aliases: ['IL'] },
  { code: 14, label: 'Indiana', aliases: ['IN'] },
  { code: 15, label: 'Iowa', aliases: ['IA'] },
  { code: 16, label: 'Kansas', aliases: ['KS'] },
  { code: 17, label: 'Kentucky', aliases: ['KY'] },
  { code: 18, label: 'Louisiana', aliases: ['LA'] },
  { code: 19, label: 'Maine', aliases: ['ME'] },
  { code: 20, label: 'Maryland', aliases: ['MD'] },
  { code: 21, label: 'Massachusetts', aliases: ['MA'] },
  { code: 22, label: 'Michigan', aliases: ['MI'] },
  { code: 23, label: 'Minnesota', aliases: ['MN'] },
  { code: 24, label: 'Mississippi', aliases: ['MS'] },
  { code: 25, label: 'Missouri', aliases: ['MO'] },
  { code: 26, label: 'Montana', aliases: ['MT'] },
  { code: 27, label: 'Nebraska', aliases: ['NE'] },
  { code: 28, label: 'Nevada', aliases: ['NV'] },
  { code: 29, label: 'New Hampshire', aliases: ['NH'] },
  { code: 30, label: 'New Jersey', aliases: ['NJ'] },
  { code: 31, label: 'New Mexico', aliases: ['NM'] },
  { code: 32, label: 'New York', aliases: ['NY'] },
  { code: 33, label: 'North Carolina', aliases: ['NC'] },
  { code: 34, label: 'North Dakota', aliases: ['ND'] },
  { code: 35, label: 'Ohio', aliases: ['OH'] },
  { code: 36, label: 'Oklahoma', aliases: ['OK'] },
  { code: 37, label: 'Oregon', aliases: ['OR'] },
  { code: 38, label: 'Pennsylvania', aliases: ['PA'] },
  { code: 39, label: 'Rhode Island', aliases: ['RI'] },
  { code: 40, label: 'South Carolina', aliases: ['SC'] },
  { code: 41, label: 'South Dakota', aliases: ['SD'] },
  { code: 42, label: 'Tennessee', aliases: ['TN'] },
  { code: 43, label: 'Texas', aliases: ['TX'] },
  { code: 44, label: 'Utah', aliases: ['UT'] },
  { code: 45, label: 'Vermont', aliases: ['VT'] },
  { code: 46, label: 'Virginia', aliases: ['VA'] },
  { code: 47, label: 'Washington', aliases: ['WA'] },
  { code: 48, label: 'West Virginia', aliases: ['WV'] },
  { code: 49, label: 'Wisconsin', aliases: ['WI'] },
  { code: 50, label: 'Wyoming', aliases: ['WY'] },
  { code: 51, label: 'District of Columbia', aliases: ['DC', 'WASHINGTON DC', 'WASHINGTON D C'] },
  { code: 52, label: 'Puerto Rico', aliases: ['PR'] },
  {
    code: 53,
    label: 'U.S. Virgin Islands or Puerto Rico',
    aliases: [
      'VI',
      'USVI',
      'VIRGIN ISLANDS',
      'U S VIRGIN ISLANDS',
      'US VIRGIN ISLANDS',
      'PR',
      'PUERTO RICO',
    ],
  },
  {
    code: 54,
    label: 'North Carolina or West Virginia',
    aliases: ['NC', 'NORTH CAROLINA', 'WV', 'WEST VIRGINIA'],
  },
  {
    code: 55,
    label: 'Pacific Territories',
    aliases: [
      'GU',
      'GUAM',
      'AS',
      'AMERICAN SAMOA',
      'MP',
      'NORTHERN MARIANA ISLANDS',
      'MARIANA ISLANDS',
      'PH',
      'PHILIPPINES',
      'PHILIPPINE ISLANDS',
    ],
  },
  {
    code: 56,
    label: 'Railroad Retirement Board',
    aliases: ['RRB', 'RAILROAD', 'RAILROAD BOARD'],
  },
  {
    code: 57,
    label: 'Enumeration at Entry',
    aliases: ['EAE'],
  },
];

/** Canonical label array indexed directly by `state_code` (`0` = empty/omitted). */
const labelsByCode: string[] = [''];
for (const entry of stateCatalog) labelsByCode[entry.code] = entry.label;

/**
 * Historical SSA area-number allocations frozen on June 25, 2011 (`ssa.gov/employer/stateweb.htm`).
 * Unlisted prefixes (`000`, `666`, `734–749`, `773–999`) stay `0` (omitted).
 */
const areaRanges: ReadonlyArray<readonly [start: number, end: number, stateCode: number]> = [
  [1, 3, 29], // New Hampshire
  [4, 7, 19], // Maine
  [8, 9, 45], // Vermont
  [10, 34, 21], // Massachusetts
  [35, 39, 39], // Rhode Island
  [40, 49, 7], // Connecticut
  [50, 134, 32], // New York
  [135, 158, 30], // New Jersey
  [159, 211, 38], // Pennsylvania
  [212, 220, 20], // Maryland
  [221, 222, 8], // Delaware
  [223, 231, 46], // Virginia
  [232, 232, 54], // North Carolina or West Virginia (shared area 232)
  [233, 236, 48], // West Virginia
  [237, 246, 33], // North Carolina
  [247, 251, 40], // South Carolina
  [252, 260, 10], // Georgia
  [261, 267, 9], // Florida
  [268, 302, 35], // Ohio
  [303, 317, 14], // Indiana
  [318, 361, 13], // Illinois
  [362, 386, 22], // Michigan
  [387, 399, 49], // Wisconsin
  [400, 407, 17], // Kentucky
  [408, 415, 42], // Tennessee
  [416, 424, 1], // Alabama
  [425, 428, 24], // Mississippi
  [429, 432, 4], // Arkansas
  [433, 439, 18], // Louisiana
  [440, 448, 36], // Oklahoma
  [449, 467, 43], // Texas
  [468, 477, 23], // Minnesota
  [478, 485, 15], // Iowa
  [486, 500, 25], // Missouri
  [501, 502, 34], // North Dakota
  [503, 504, 41], // South Dakota
  [505, 508, 27], // Nebraska
  [509, 515, 16], // Kansas
  [516, 517, 26], // Montana
  [518, 519, 12], // Idaho
  [520, 520, 50], // Wyoming
  [521, 524, 6], // Colorado
  [525, 525, 31], // New Mexico
  [526, 527, 3], // Arizona
  [528, 529, 44], // Utah
  [530, 530, 28], // Nevada
  [531, 539, 47], // Washington
  [540, 544, 37], // Oregon
  [545, 573, 5], // California
  [574, 574, 2], // Alaska
  [575, 576, 11], // Hawaii
  [577, 579, 51], // District of Columbia
  [580, 580, 53], // U.S. Virgin Islands or Puerto Rico (shared area 580)
  [581, 584, 52], // Puerto Rico
  [585, 585, 31], // New Mexico
  [586, 586, 55], // Pacific Territories (Guam, American Samoa, Northern Mariana Islands, Philippines)
  [587, 588, 24], // Mississippi
  [589, 595, 9], // Florida
  [596, 599, 52], // Puerto Rico
  [600, 601, 3], // Arizona
  [602, 626, 5], // California
  [627, 645, 43], // Texas
  [646, 647, 44], // Utah
  [648, 649, 31], // New Mexico
  [650, 653, 6], // Colorado
  [654, 658, 40], // South Carolina
  [659, 665, 18], // Louisiana
  // 666 never assigned
  [667, 675, 10], // Georgia
  [676, 679, 4], // Arkansas
  [680, 680, 28], // Nevada
  [681, 690, 33], // North Carolina
  [691, 699, 46], // Virginia
  [700, 728, 56], // Railroad Retirement Board (issued through June 1963)
  [729, 733, 57], // Enumeration at Entry (2002–2011)
  // 734–749 unassigned prior to June 25, 2011 randomization
  [750, 751, 11], // Hawaii
  [752, 755, 24], // Mississippi
  [756, 763, 42], // Tennessee
  [764, 765, 3], // Arizona
  [766, 772, 9], // Florida
  // 773–999 unassigned / randomized / invalid
];

/** O(1) lookup table from 3-digit area number (`0..999`) to 1-byte `state_code` (`0..57`). */
const areaToStateCode = new Uint8Array(1000);
for (const [start, end, stateCode] of areaRanges) {
  for (let area = start; area <= end; area++) areaToStateCode[area] = stateCode;
}

function normalizePlaceKey(value: string): string {
  return value
    .replace(/\p{M}/gu, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, ' ')
    .trim();
}

const placeKeyToCodes = new Map<string, number[]>();
function registerAlias(key: string, code: number): void {
  const normalized = normalizePlaceKey(key);
  if (!normalized) return;
  const list = placeKeyToCodes.get(normalized);
  if (list) {
    if (!list.includes(code)) list.push(code);
  } else {
    placeKeyToCodes.set(normalized, [code]);
  }
}

for (const entry of stateCatalog) {
  registerAlias(entry.label, entry.code);
  for (const alias of entry.aliases) registerAlias(alias, entry.code);
}

/** Look up compact `state_code` (`0` = omitted) for a 3-digit SSA area number (`0..999`). */
export function areaNumberToStateCode(area: number): number {
  if (!Number.isInteger(area) || area < 0 || area > 999) return 0;
  return areaToStateCode[area] ?? 0;
}

/** Return the human-readable `issuing_state` label for a stored `state_code`, or `undefined` for `0`. */
export function stateLabelByCode(code: number): string | undefined {
  if (!Number.isInteger(code) || code <= 0 || code >= labelsByCode.length) return undefined;
  return labelsByCode[code] || undefined;
}

const trailingCountry = new Set(['US', 'USA', 'UNITED STATES', 'UNITED STATES OF AMERICA']);

/**
 * Resolve a caller's `place` filter (state name, USPS code, territory, Railroad Retirement Board,
 * or Enumeration at Entry) to matching `state_code` integers. Returns `[]` when unrecognized.
 */
export function resolveSsaStateCodes(place: string): number[] {
  const parts = place
    .split(',')
    .map((part) => normalizePlaceKey(part))
    .filter(Boolean);
  while (parts.length > 1 && trailingCountry.has(parts[parts.length - 1] ?? '')) {
    parts.pop();
  }
  const direct = placeKeyToCodes.get(parts.join(' '));
  // SSDI indexes issuing state only, never cities, so match exact state/territory terms only.
  return direct ? [...direct] : [];
}
