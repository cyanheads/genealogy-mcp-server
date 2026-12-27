/**
 * @fileoverview Parse 100-byte SSA Death Master File rows while strictly discarding SSNs in memory.
 * @module services/mirror/us-ssdi/parse-line
 */
import { SourceIdentityError } from '../download.js';
import { areaNumberToStateCode } from './ssa-areas.js';
import {
  type CompactSsdiRow,
  encodeSsdiRowId,
  PROOF_NONE,
  PROOF_PROVEN_BY_CERTIFICATE,
  PROOF_VERIFIED,
  SSA_RANDOMIZATION_BIRTH_DATE,
} from './ssdi-codec.js';

/** Exact width of each SSA Death Master File fixed-width record excluding its trailing LF (`\n`). */
export const SSDI_LINE_BYTES = 100;

function trimAscii(buf: Buffer, start: number, end: number): string {
  let lo = start;
  let hi = end;
  while (lo < hi && buf[lo] === 0x20) lo++;
  while (hi > lo && buf[hi - 1] === 0x20) hi--;
  return lo === hi ? '' : buf.toString('latin1', lo, hi);
}

function parseAsciiDigits(buf: Buffer, start: number, length: number): number | undefined {
  let value = 0;
  for (let i = 0; i < length; i++) {
    const ch = buf[start + i];
    if (ch === undefined || ch < 0x30 || ch > 0x39) return undefined;
    value = value * 10 + (ch - 0x30);
  }
  return value;
}

/**
 * Parse an 8-byte `MMDDYYYY` DMF date slice into packed `YYYYMMDD` integer (`0` for empty `00000000`
 * or all blanks). Throws `SourceIdentityError` without echoing any line bytes on non-digit garbage.
 */
function parseDmfDate(buf: Buffer, start: number, label: string): number {
  let allSpaces = true;
  for (let i = 0; i < 8; i++) {
    if (buf[start + i] !== 0x20) {
      allSpaces = false;
      break;
    }
  }
  if (allSpaces) return 0;
  const month = parseAsciiDigits(buf, start, 2);
  const day = parseAsciiDigits(buf, start + 2, 2);
  const year = parseAsciiDigits(buf, start + 4, 4);
  if (month === undefined || day === undefined || year === undefined) {
    throw new SourceIdentityError(`Invalid SSDI ${label} date field.`);
  }
  if (year === 0 && month === 0 && day === 0) return 0;
  return year * 10000 + month * 100 + day;
}

/**
 * Parse one 100-byte SSA Death Master File line into a compact columnar row.
 *
 * Security invariant: bytes `[1..10)` (SSN) are NEVER converted to a string, copied, hashed,
 * logged, or included in errors. Only the 3-digit area prefix `[1..4)` is read as integer digits
 * to look up `state_code`, and `[1..10)` is dropped immediately before returning.
 */
export function parseSsdiLine(
  line: Buffer,
  fileIndex: number,
  ordinal: number,
): CompactSsdiRow | undefined {
  if (line.length !== SSDI_LINE_BYTES) {
    throw new SourceIdentityError('Unexpected SSDI fixed-width record length.');
  }
  // [0..1) record type (' ' in full master snapshots)
  if (line[0] !== 0x20) {
    throw new SourceIdentityError('Unexpected SSDI record type code.');
  }
  // [1..10) 9-digit SSN: validate ASCII digits and derive ONLY 3-digit area code, never persisting SSN.
  for (let i = 1; i < 10; i++) {
    const b = line[i];
    if (b === undefined || b < 0x30 || b > 0x39) {
      throw new SourceIdentityError('Invalid SSN digits in SSDI record.');
    }
  }
  const area = ((line[1] ?? 48) - 48) * 100 + ((line[2] ?? 48) - 48) * 10 + ((line[3] ?? 48) - 48);

  const lastName = trimAscii(line, 10, 30);
  const suffix = trimAscii(line, 30, 34);
  const firstName = trimAscii(line, 34, 49);
  const middleName = trimAscii(line, 49, 64);
  if (!firstName && !lastName) return undefined;

  const proofByte = line[64];
  let proofCode: number;
  if (proofByte === 0x20) proofCode = PROOF_NONE;
  else if (proofByte === 0x56)
    proofCode = PROOF_VERIFIED; // 'V'
  else if (proofByte === 0x50)
    proofCode = PROOF_PROVEN_BY_CERTIFICATE; // 'P'
  else throw new SourceIdentityError('Unexpected SSDI proof code.');

  const deathDate = parseDmfDate(line, 65, 'death');
  const birthDate = parseDmfDate(line, 73, 'birth');

  // Omit issuing_state for decedents born on or after June 25, 2011 (SSA randomization) and
  // for unassigned/randomized area ranges (000, 666, 734–749, 773–999).
  const stateCode = birthDate >= SSA_RANDOMIZATION_BIRTH_DATE ? 0 : areaNumberToStateCode(area);

  return {
    id: encodeSsdiRowId(fileIndex, ordinal),
    last_name: lastName,
    first_name: firstName,
    middle_name: middleName || null,
    suffix: suffix || null,
    death_date: deathDate,
    birth_date: birthDate,
    state_code: stateCode,
    proof_code: proofCode,
  };
}
