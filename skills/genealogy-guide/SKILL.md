---
name: genealogy-guide
description: Use genealogy_* tools to distinguish people with similar names, trace a WikiTree family, check a relationship against archival records, follow an emigrant between countries, or locate an Open Archives transcription.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.3"
---

## Scope

Use this workflow when a claim needs both a person and evidence for an event or relationship. Public sources require no credentials. For a known profile or archival record, begin with its identifier. For an unknown person, begin with names and the dates, places, or relatives already established.

## Identifiers

| Evidence | Where to obtain the identifier |
| --- | --- |
| WikiTree profile | Copy the numeric `id`, the `wikitree_id` page name when supplied, or the canonical profile URL from a candidate returned by `genealogy_find_person` or `genealogy_search_profiles`. |
| Open Archives indexed record | Copy the `record_id` from an Open Archives hit returned by `genealogy_find_person` or `genealogy_search_records`. The canonical Open Archives record URL also works. Preserve the identifier's case. |
| Swedish birth or marriage entry | Copy the `record_id` (`riksarkivet:ID`) or the register URL from a `se_births` or `se_marriages` row. |
| Slave ship voyage | Copy `voyage_id` from an `african_names` row to list everyone recorded from that voyage. |
| Open Archives transcribed page | Copy the opaque `id` or public page URL from `genealogy_search_transcriptions`. |
| Other indexes | Use the collection link and published reference from the row as the citation. The search row contains the available record. |

Keep the source with each identifier. To link a profile to an archival record, compare the people and facts in the sources.

## Gates

- Before selecting a candidate, compare the dates, places, `birth_surname`, `data_status`, parent certainty (`father_status` / `mother_status`), and named relatives. Keep plausible candidates separate when those clues leave a tie. Read the person's role on each record before treating the event as theirs, and preserve the precision of the source dates.
- Before reporting an index miss, check its geography, available years, filters and readiness under `topic: "sources"` in `genealogy_list_reference` (pass `filter` to list one country by code or name, or to narrow by source ID, kind, or publisher). Check the discovery outcome and its applied filters. `skipped` and `unavailable` indicate searches that could not supply matches. A successful empty result establishes what was visible under the applied filters and privacy policy. Most indexes cover one region, office or span, and the source description names its gaps.
- Before treating a hit as the name searched, read the recorded name and the notices. Some sources also return aliases, related spellings, word stems, or names that only sound alike, and list the exact ones first.
- Before drawing a kinship conclusion from an empty comparison, check the generation limit and `open_end_count_a` and `open_end_count_b`. Withheld or unknown parent links leave those branches unresolved. List them with `include_open_ends: true`, or inspect one branch with `genealogy_get_relatives`.

## Workflows

### Trace a family

Start with `genealogy_find_person` when the evidence could be in several sources. Discovery interprets a place as a birth location in WikiTree and as an event place or an index-specific place in archival records. A country filter scopes record sources. Discovery returns up to `limit` matches per source, 5 by default and 10 at most. To read further in one source, pass its `applied_filters` with its `next_offset` as `offset` to `genealogy_search_profiles` or `genealogy_search_records`. If discovery is too broad, use `genealogy_search_profiles` with known parents or distinct birth and death locations.

After choosing a candidate, read the profile with `genealogy_get_profiles` and inspect its family with `genealogy_get_relatives`. For two resolved candidates, `genealogy_find_common_ancestors` compares their visible pedigrees. `nearest` holds the closest shared ancestors on every page along with their shortest published `line_from_a` and `line_from_b` descent steps (and `link_status` certainty), `common_total` counts all shared ancestors, and `common` pages the full list nearest first, continued with `next_offset`. Use the generation distances and descent lines to describe the reported connection, then inspect each branch and seek evidence for the connecting relationships.

### Verify an event or relationship

Choose an index that covers the event and place, then use `genealogy_search_records` to follow up on the discovery result or search the event directly. Sources that record a birth date or an age also accept `birth_year_from` and `birth_year_to` alongside event years, which separates namesakes better than an event year does. For Open Archives, try a paired-name expression such as `A & B` when both people may appear in the same record, and note that Open Archives matches archive place spellings literally (for example, `'s-Gravenhage` rather than `Den Haag`). Read the hit with `genealogy_get_record` and compare the named people, their roles, `age`, `profession`, `residence`, `remarks`, and the recorded relationships. A source citation (`book`, `document_number`, `folio`, `registry_number`) and the record or collection link let readers check the claim.

### Follow an emigrant or a sparse name

Pair the two ends of a move: a departure, birth or marriage in one country and an arrival, naturalization or death in the other. Set `country` in `genealogy_find_person` to search one end at a time. Passenger lists often give an initial or a title such as MRS in place of a given name, so search those by `last_name` with a birth year or `ship`, then compare the age, ship and month. A probate or inquest file at the destination can name the place of residence that the passenger list lacks.

Swedish parish registers name a child without a surname. On `se_births`, `last_name` matches the father, and `relation_type` father or mother finds the children of one parent. Women usually kept their own patronymic after marriage, so search a wife under it.

### Find text on an archival page

If the name index yields little or you already know the collection, use `genealogy_search_transcriptions` to search page text. Try a distinctive phrase or spelling variant, or use `query: "*"` (without year filters) to browse complete `facets` counts at the archive, collection, or inventory level and list pages in an inventory. Narrow first by archive, then by collection and inventory as known. Record year filters refer to the event, while transcription year filters refer to the inventory span. If the transcription search reaches its result window, narrow the search and restart at the first page. Open a hit with `genealogy_get_transcription` and compare the transcription with the linked scan when the reading matters and a scan is available.

Use the `search_syntax` topic in `genealogy_list_reference` for source-specific name matching, wildcards, phonetics and phrase syntax.
