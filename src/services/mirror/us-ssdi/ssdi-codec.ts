/**
 * @fileoverview Zero-dependency compact SSDI rowid, packed-date, and record-materialization codec.
 * @module services/mirror/us-ssdi/ssdi-codec
 */
import type { GenealogyDate, GenealogyRecord } from '../../genealogy/records.js';

/**
 * Rowid stride separating archive files (`file_index * 1e9 + ordinal`).
 * Each SSDI file has ~29.2M rows (< 1e9), keeping all 3 files within 32-bit integers while
 * preserving exact `(file_index, ordinal)` ordering with zero extra primary-key index.
 */
export const SSDI_FILE_STRIDE = 1_000_000_000;

/** June 25, 2011 packed as `YYYYMMDD`: SSN randomization cutoff for decedent birth dates. */
export const SSA_RANDOMIZATION_BIRTH_DATE = 2011_06_25;

export const PROOF_NONE = 0;
export const PROOF_VERIFIED = 1;
export const PROOF_PROVEN_BY_CERTIFICATE = 2;

export interface CompactSsdiRow {
  birth_date: number;
  death_date: number;
  first_name: string;
  id: number;
  last_name: string;
  middle_name: string | null;
  proof_code: number;
  state_code: number;
  suffix: string | null;
}

/** Encode `(fileIndex, ordinal)` into a compact positive integer SQLite `rowid` primary key. */
export function encodeSsdiRowId(fileIndex: number, ordinal: number): number {
  return fileIndex * SSDI_FILE_STRIDE + ordinal;
}

/** Recover the 0-based archive `file_index` from a compact SSDI `rowid`. */
export function decodeSsdiFileIndex(rowId: number): number {
  return Math.floor(rowId / SSDI_FILE_STRIDE);
}

/**
 * Unpack a stored `YYYYMMDD` integer (`0` = empty) back into a lossless `GenealogyDate` with the
 * original DMF `MMDDYYYY` string in `raw`. Zero months/days (`12001975`, `00001975`) stay omitted
 * from numeric fields while keeping exact `raw`.
 */
export function unpackSsdiDate(packed: number): GenealogyDate | undefined {
  if (!Number.isInteger(packed) || packed <= 0) return undefined;
  const year = Math.floor(packed / 10000);
  const month = Math.floor((packed % 10000) / 100);
  const day = packed % 100;
  const raw = `${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}${String(year).padStart(4, '0')}`;
  if (year < 1 || year > 9999) return { raw };
  if (month < 1 || month > 12) return { raw, year };
  if (day < 1 || day > 31) return { raw, year, month };
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return { raw, year, month };
  }
  return { raw, year, month, day };
}

/** Materialize one compact columnar SQLite row into a public `GenealogyRecord` JSON object. */
export function materializeSsdiRecord(
  row: CompactSsdiRow,
  stateLabel: (code: number) => string | undefined,
): GenealogyRecord {
  const fullName = [row.first_name, row.middle_name, row.last_name, row.suffix]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(' ');
  const deathDate = unpackSsdiDate(row.death_date);
  const birthDate = unpackSsdiDate(row.birth_date);
  const issuingState = row.state_code > 0 ? stateLabel(row.state_code) : undefined;
  const details: GenealogyRecord['details'] = {};
  if (birthDate) {
    details.birth_date = {
      raw: birthDate.raw,
      ...(birthDate.year !== undefined && { year: birthDate.year }),
      ...(birthDate.month !== undefined && { month: birthDate.month }),
      ...(birthDate.day !== undefined && { day: birthDate.day }),
    };
  }
  if (issuingState) details.issuing_state = issuingState;
  if (row.proof_code === PROOF_VERIFIED) {
    details.proof = 'verified';
    details.proof_code = 'V';
  } else if (row.proof_code === PROOF_PROVEN_BY_CERTIFICATE) {
    details.proof = 'proven_by_certificate';
    details.proof_code = 'P';
  }
  return {
    record_type: 'death',
    persons: [{ name: fullName, role: 'decedent' }],
    ...(deathDate && { event_date: deathDate }),
    details,
  };
}
