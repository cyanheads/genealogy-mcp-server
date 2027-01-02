/**
 * @fileoverview NARA POW.MERGED2, 101.1DP.pdf reference pp. 16–20 and Appendix A.
 * @module services/mirror/nara/pow
 */

import { surnameIndex } from '../name-tokens.js';
import type { ProjectedRow } from '../project-row.js';
import { dated, present, wordsIndex } from '../row-reader.js';
import { splitArmyName } from './army.js';
import { residenceStates } from './army-codes.js';
import { parseNaraArrivalDate } from './code-tables.js';

// Appendix A, pp. 43–45. Only the numeric state codes coincide with enlistment codes.
const territories = new Map([
  ['R8', 'At sea'],
  ['R5', 'U.S. at large'],
  ['R0', 'Alaska'],
  ['R2', 'Hawaii'],
  ['R1', 'Panama Canal'],
  ['R3', 'Philippine Islands'],
  ['R4', 'Puerto Rico (including Virgin Islands and Cuba)'],
  ['K9', 'Canada'],
]);
const theaters = new Map([
  ['1', 'North American'],
  ['3', 'Pacific'],
  ['4', 'Southwest Pacific'],
  ['5', 'Asiatic'],
  ['7', 'European'],
  ['8', 'Middle East'],
  ['9', 'North African'],
]);
const areas = new Map([
  ['14', 'Aleutian Islands'],
  ['30', 'Guam'],
  ['32', 'Midway Island'],
  ['33', 'Wake Island'],
  ['34', 'Gilbert Islands'],
  ['35', 'Ellice Islands'],
  ['36', 'Marshall Islands'],
  ['37', 'Caroline Islands'],
  ['38', 'Marianas Islands'],
  ['39', 'Bonin and Kazan Islands'],
  ['3A', 'South Pacific'],
  ['3B', 'New Hebrides'],
  ['3C', 'New Caledonia'],
  ['3D', 'Coral Sea'],
  ['3E', 'Fiji'],
  ['3F', 'Tonga Tabu'],
  ['3G', 'New Zealand'],
  ['3H', 'Solomon Islands'],
  ['3I', 'Samoa'],
  ['4A', 'Borneo'],
  ['42', 'Java'],
  ['43', 'New Guinea'],
  ['44', 'Celebes'],
  ['45', 'Philippine Islands'],
  ['46', 'New Britain Island'],
  ['47', 'Admiralty Islands'],
  ['48', 'Timor'],
  ['49', 'Amboina and Ceram'],
  ['51', 'China'],
  ['52', 'India'],
  ['53', 'Burma'],
  ['54', 'Japan'],
  ['55', 'Formosa'],
  ['56', 'French Indo China'],
  ['57', 'Kuril'],
  ['58', 'Malaya'],
  ['59', 'Russia'],
  ['5A', 'Sumatra'],
  ['5B', 'Thailand'],
  ['71', 'British Isles'],
  ['72', 'Germany'],
  ['74', 'Holland'],
  ['75', 'Hungary'],
  ['76', 'France'],
  ['77', 'Belgium'],
  ['78', 'Norway'],
  ['79', 'Denmark'],
  ['7A', 'Poland'],
  ['7B', 'Austria'],
  ['7C', 'Sweden'],
  ['7D', 'Switzerland'],
  ['7E', 'Czechoslovakia'],
  ['81', 'Turkey'],
  ['82', 'Egypt'],
  ['83', 'Libya'],
  ['84', 'Liberia'],
  ['85', 'Syria'],
  ['86', 'Gold Coast'],
  ['87', 'Rumania'],
  ['88', 'Greece'],
  ['89', 'Yugoslavia'],
  ['8A', 'Bulgaria'],
  ['8C', 'Albania'],
  ['92', 'Spanish Morocco'],
  ['93', 'French Morocco'],
  ['94', 'Algeria'],
  ['95', 'Tunisia'],
  ['96', 'Portugal'],
  ['98', 'Italy'],
  ['99', 'Spain'],
  ['9A', 'Sicily'],
  ['9B', 'Sardinia'],
  ['9C', 'Corsica'],
]);
const services = new Map([
  ['1', 'Army'],
  ['2', 'Navy'],
  ['3', 'Marine Corps'],
  ['4', 'Merchant Marine'],
  ['6', 'Civilian'],
]);
const powers = new Map([
  ['1', 'Germany'],
  ['2', 'Japan'],
  ['9', 'Other'],
]);
// Reviewed legible entries in the camp lists (reference pp. 47–48, 54–55). Other codes stand alone.
const camps = new Map([
  ['002', 'Stalag 2A, Neubrandenburg'],
  ['003', 'Stalag 2B, Hammerstein'],
  ['004', 'Stalag 3B, Fürstenberg'],
  ['005', 'Stalag 3C, Alt Drewitz'],
  ['006', 'Stalag 4B, Mühlberg'],
  ['007', 'Stalag 5A, Ludwigsburg'],
  ['013', 'Stalag 7A, Moosburg'],
  ['014', 'Stalag 7B, Memmingen'],
  ['023', 'Stalag 13D, Nürnberg'],
  ['025', 'Stalag 17B, Gneixendorf'],
  ['032', 'Stalag Luft 1, Barth'],
  ['033', 'Stalag Luft 3, Sagan'],
  ['061', 'Stalag 11B, Fallingbostel'],
  ['063', 'Stalag 12A, Limburg'],
  ['501', 'Cabanatuan, Luzon'],
  ['502', 'Davao, Mindanao'],
  ['503', 'Old Bilibid Prison'],
  ['504', "O'Donnell, Tarlac"],
  ['521', 'Philippines, camp unspecified'],
  ['522', 'Camp Holmes, Baguio'],
  ['524', 'Los Baños'],
  ['525', 'Manila area'],
  ['526', 'Santo Tomas, Manila'],
  ['601', 'Fukuoka Camp 1, Kashii'],
  ['611', 'Osaka main camp'],
  ['617', 'Tokyo POW camp, Shinjuku'],
]);

function report(raw: string) {
  if (!raw.trim()) return;
  if (!/[1-6]$/u.test(raw)) return { raw };
  const year = 1940 + Number(raw[4]);
  const date = parseNaraArrivalDate([year, raw.slice(2, 4), raw.slice(0, 2)].join('-'));
  return { ...date, raw, year };
}

/** Status, rather than an inferred age, is the only death evidence on these cards. */
export function projectPow(card: string, cutoff: number | undefined): ProjectedRow | undefined {
  const status = card.slice(72, 73);
  if (cutoff !== undefined && status !== '4' && status !== '5') return;
  const name = card.slice(8, 32).trim();
  if (!/[A-Z]/u.test(name)) return;
  const { first, last } = splitArmyName(name);
  const stateCode = card.slice(53, 55);
  const state = /^\d\d$/u.test(stateCode)
    ? residenceStates.get(stateCode)
    : territories.get(stateCode);
  const area = card.slice(64, 66);
  const location = areas.get(area);
  const theater = location || area.endsWith('0') ? theaters.get(area.slice(0, 1)) : undefined;
  const power = card.slice(73, 74),
    camp = card.slice(74, 77),
    service = card.slice(41, 42);
  const ship = card.slice(77, 80);
  const sinking = /(?:SS|OS|DS)$/u.test(ship);
  const statusText =
    status === '4'
      ? 'Death by execution, ship sinking or attempted escape'
      : status === '5'
        ? 'Died as prisoner of war'
        : /^[789]$/u.test(status)
          ? 'Returned to military control, liberated or repatriated'
          : undefined;
  const event = report(card.slice(47, 52));
  return {
    first: wordsIndex(first),
    last: surnameIndex(last),
    place: wordsIndex(state ?? '', location ?? '', theater ?? '', powers.get(power) ?? ''),
    record: {
      record_type: 'prisoner of war',
      persons: [{ name, role: 'prisoner or internee' }],
      ...(event && { event_date: event }),
      details: present({
        serial_number: card.slice(0, 8).trim(),
        grade: card.slice(32, 38).trim(),
        grade_code: card.slice(38, 41).trim(),
        service_code: service.trim(),
        service: services.get(service),
        arm: card.slice(42, 45).trim(),
        arm_code: card.slice(45, 47).trim(),
        home_state_code: stateCode.trim(),
        home_state: state,
        organization_type: card.slice(55, 58).trim(),
        parent_unit: card.slice(58, 62).trim(),
        parent_unit_type: card.slice(62, 64).trim(),
        capture_area_code: area.trim(),
        capture_area: location,
        capture_theater: theater,
        latest_report_date: dated(report(card.slice(66, 71))),
        status_code: status.trim(),
        status: statusText,
        detaining_power_code: power.trim(),
        detaining_power: powers.get(power),
        camp_code: camp.trim(),
        camp: camps.get(camp),
        ship_sinking: sinking ? ship.trim() : undefined,
        repatriation_code: sinking ? undefined : ship.slice(0, 1).trim(),
        other_card_marks: sinking ? undefined : ship.slice(1).trim(),
        catalog_naid: '1263907',
      }),
    },
  };
}
