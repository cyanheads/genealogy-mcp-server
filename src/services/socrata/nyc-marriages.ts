/**
 * @fileoverview Resolve the names sharing a New York City marriage certificate.
 * @module services/socrata/nyc-marriages
 */
import { z } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { foldWords } from '../genealogy/name-folding.js';
import type { GenealogyRecord } from '../genealogy/records.js';
import { readColumnDate } from '../genealogy/source-date.js';
import { cell, type Row, rowSchema, surnameCell } from './socrata-row.js';
import { literal } from './soql.js';

const pageSize = 5000;
// Leave space in the URL for the dataset, projection, ordering and paging parameters.
const maxPredicateBytes = 5500;
const partialNotice =
  'Some NYC marriage certificate lookups were incomplete. Only verified groups are shown alongside the registered people.';

interface Certificate {
  county: string;
  number: string;
  year: string;
}

function certificate(row: Row, cutoff: number | undefined): Certificate | undefined {
  const county = cell(row, 'county');
  const year = cell(row, 'year');
  const number = cell(row, 'number');
  if (
    !county ||
    !number ||
    !year ||
    !/^\d{4}$/u.test(year) ||
    (cutoff !== undefined && Number(year) > cutoff)
  )
    return;
  return { county, year, number };
}

const key = (c: Certificate) => JSON.stringify([c.county, c.year, c.number]);

/** Group numbers by borough and year so a large page needs only a few requests. */
function* batches(certs: Iterable<Certificate>) {
  const grouped = Map.groupBy(certs, (c) => JSON.stringify([c.county, c.year]));
  let clauses: string[] = [];
  let size = 0;
  const bytes = (text: string) => new URLSearchParams({ q: text }).toString().length;
  for (const group of grouped.values()) {
    const first = group[0];
    if (!first) continue;
    const prefix = `(county=${literal(first.county)} AND year=${literal(first.year)} AND number in (`;
    const overhead = bytes(` OR ${prefix}))`);
    let numbers: string[] = [];
    for (const cert of group) {
      const number = literal(cert.number);
      const weight = bytes(`,${number}`);
      if (weight + overhead > maxPredicateBytes) continue;
      if (size + weight + (numbers.length ? 0 : overhead) > maxPredicateBytes) {
        if (numbers.length) clauses.push(`${prefix}${numbers.join(',')}))`);
        yield clauses.join(' OR ');
        numbers = [];
        clauses = [];
        size = 0;
      }
      size += weight + (numbers.length ? 0 : overhead);
      numbers.push(number);
    }
    if (numbers.length) clauses.push(`${prefix}${numbers.join(',')}))`);
  }
  if (clauses.length) yield clauses.join(' OR ');
}

/** Compare complete calendar dates before folding duplicates or spelling variants. */
function fullDate(row: Row) {
  const { year, month, day } = readColumnDate(cell(row, 'year') ?? '', {
    yearOnly: true,
    month: cell(row, 'month'),
    day: cell(row, 'day'),
  });
  if (
    !year ||
    !month ||
    !day ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate()
  )
    return;
  return Date.UTC(year, month - 1, day);
}

const missingName = /^(?:unk\.?|unknown|none|not (?:stated|known|recorded)|unnamed)$/iu;

function addNames(record: GenealogyRecord, primary: Row, group: Row[]) {
  const registered = record.persons[0]?.name;
  if (!registered) return false;
  const date = fullDate(primary);
  const names = new Set<string>();
  let certain = date !== undefined;
  for (const row of group) {
    const first = cell(row, 'first_name');
    const last = surnameCell(row, 'last_name');
    const name = [first, last].filter(Boolean).join(' ');
    if (name) names.add(name);
    if (
      !first ||
      !last ||
      fullDate(row) !== date ||
      missingName.test(first) ||
      missingName.test(last)
    )
      certain = false;
  }
  if (!names.delete(registered)) return false;
  for (const name of names) {
    const role =
      certain && names.size === 1 && foldWords(name) !== foldWords(registered)
        ? 'other party on certificate'
        : 'shares certificate number';
    record.persons.push({ name, role });
  }
  return true;
}

/**
 * Enrich only complete batches. A failed page may conceal contradictory evidence.
 * Exact key equality confines the lookup to years already allowed by the primary query.
 */
export async function addMarriageParties(
  rows: Row[],
  records: GenealogyRecord[],
  cutoff: number | undefined,
  signal: AbortSignal,
  read: (params: Record<string, string>, signal: AbortSignal) => Promise<unknown>,
) {
  const targets = new Map<string, Certificate>();
  for (const row of rows) {
    const c = certificate(row, cutoff);
    if (c) targets.set(key(c), c);
  }
  const groups = new Map<string, Row[]>();
  const lookup = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  try {
    for (const where of batches(targets.values())) {
      const complete: Row[] = [];
      for (let offset = 0; ; offset += pageSize) {
        lookup.throwIfAborted();
        const page = rowSchema.parse(
          await read(
            {
              $select: 'first_name,last_name,county,number,year,month,day',
              $where: where,
              $order: ':id',
              $limit: String(pageSize),
              $offset: String(offset),
            },
            lookup,
          ),
        );
        complete.push(...page);
        if (page.length < pageSize) break;
      }
      for (const row of complete) {
        const c = certificate(row, cutoff);
        if (!c) continue;
        const id = key(c);
        if (!targets.has(id)) continue;
        const group = groups.get(id) ?? [];
        group.push(row);
        groups.set(id, group);
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!lookup.aborted && !(error instanceof McpError || error instanceof z.ZodError)) throw error;
  }
  signal.throwIfAborted();
  let incomplete = false;
  for (const [i, row] of rows.entries()) {
    const c = certificate(row, cutoff);
    const record = records[i];
    const group = c && groups.get(key(c));
    if (!group || !record || !addNames(record, row, group)) incomplete = true;
  }
  return incomplete ? partialNotice : undefined;
}
