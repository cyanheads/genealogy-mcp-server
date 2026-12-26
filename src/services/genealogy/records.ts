/** @fileoverview Shared search, date and provenance contracts for archival and index records. */
import { z } from '@cyanheads/mcp-ts-core';

export const dateSchema = z
  .object({
    raw: z.string().describe('Date as recorded by the source.'),
    year: z.number().int().optional().describe('Known year.'),
    month: z.number().int().optional().describe('Known calendar month.'),
    day: z.number().int().optional().describe('Known day of month.'),
    status: z.string().optional().describe('Source qualification such as an approximate date.'),
  })
  .describe('Source date with its available precision.');

export const recordSchema = z
  .object({
    record_type: z.string().describe('Kind of document or index entry.'),
    persons: z
      .array(
        z
          .object({
            name: z.string().describe('Recorded name.'),
            role: z.string().describe('Role in this record.'),
          })
          .describe('Person named in the indexed event.'),
      )
      .describe('People appearing in the record.'),
    event_date: dateSchema.optional().describe('Date of the indexed event.'),
    event_place: z.string().optional().describe('Place named by the source.'),
    details: z
      .record(z.string(), z.json())
      .describe('Source-specific citation, identifying fields and event metadata.'),
    url: z.string().optional().describe('Source record or index URL.'),
    record_id: z
      .string()
      .optional()
      .describe('Archival identifier accepted by genealogy_get_record.'),
  })
  .describe('One cited record. A match does not establish identity.');

export const recordPageSchema = z.object({
  source: z.string().describe('Record source identifier.'),
  total: z.number().int().nonnegative().describe('Number of matches under the applied filters.'),
  offset: z.number().int().describe('First requested upstream position.'),
  limit: z.number().int().describe('Effective page size.'),
  has_more: z.boolean().describe('Whether another accessible page follows.'),
  next_offset: z.number().int().optional().describe('Pass as offset to read the next page.'),
  as_of: z.string().optional().describe('Publication or update date of the source snapshot.'),
  records: z.array(recordSchema).describe('Matching records in source order.'),
  notices: z
    .array(z.string())
    .optional()
    .describe('Coverage, empty-match and pagination guidance.'),
});
export type RecordPage = z.infer<typeof recordPageSchema>;
export type GenealogyRecord = z.infer<typeof recordSchema>;
export type GenealogyDate = z.infer<typeof dateSchema>;

export type RecordQuery = {
  archive_code?: string | undefined;
  birth_place?: string | undefined;
  birth_year_from?: number | undefined;
  birth_year_to?: number | undefined;
  certificate_number?: string | undefined;
  country?: string | undefined;
  event_place?: string | undefined;
  first_name?: string | undefined;
  last_name?: string | undefined;
  limit: number;
  offset: number;
  place?: string | undefined;
  query?: string | undefined;
  relation_type?: string | undefined;
  sort?: number | undefined;
  soundex?: string | undefined;
  source: string;
  source_type?: string | undefined;
  year_from?: number | undefined;
  year_to?: number | undefined;
};

export interface SourceDescriptor {
  access: 'live' | 'mirror';
  as_of?: string | undefined;
  count_date?: string;
  country: string[];
  description: string;
  filters: string[];
  id: string;
  kind: string;
  metadata_url?: string;
  place_filter?: string;
  place_values?: string[];
  publisher: string;
  searchable_year_from?: number;
  searchable_year_to?: number;
  source_rows?: number;
  url: string;
  year_from?: number;
  year_to?: number;
}
