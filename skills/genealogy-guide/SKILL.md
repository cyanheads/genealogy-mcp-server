---
name: genealogy-guide
description: Use genealogy_* tools to pick between discovery and matching, resolve record and manifest identifiers, interpret privacy omissions, avoid place and spelling traps, trace WikiTree pedigrees, or read archival transcriptions.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.8"
---

## Scope

Use this guide when connecting a person across WikiTree contributor research and documentary archives across Europe, Africa, the Americas, and Australia. Public live sources need no credentials; mirrored sources require an initialized local mirror. Start with an identifier when you have one, or with names, dates, places, or relatives when you do not.

## Identifiers

| Evidence | Where to obtain the identifier |
| --- | --- |
| WikiTree profile | Copy the numeric `id`, `wikitree_id` page name, or canonical profile URL from `genealogy_find_person`, `genealogy_search_profiles`, or `genealogy_match_profiles`. |
| Open Archives record | Copy `record_id` (`archive_code:identifier`) or the canonical record URL from `genealogy_find_person`, `genealogy_search_records`, or `genealogy_match_records`. Older `openarch.nl` links work too. Preserve identifier case. |
| Swedish birth or marriage entry | Copy `record_id` (`riksarkivet:ID`) or the register URL from a `se_births` or `se_marriages` row. |
| Mirrored Swedish court case | Copy `record_id` (`se_medelstad_court:<Loepnr>` or `se_vastra_harad_court:<Paragraf.Id>`) from `se_medelstad_court` or `se_vastra_harad_court` and pass it to `genealogy_get_record`. |
| NARA passenger manifest | Copy `manifest_id` from a `us_german_arrivals`, `us_italian_arrivals`, `us_russian_arrivals`, or `us_irish_famine_arrivals` row to list everyone under that manifest ID without a name. Check the date on Irish arrivals because an ID can cover two voyages. |
| Slave ship voyage | Copy `voyage_id` from an `african_names` row to list everyone recorded from that voyage without a name. |
| Open Archives transcribed page | Copy the opaque `id` or public page URL from `genealogy_search_transcriptions`. |
| Other indexes | Use the row's collection URL and published reference as the citation; the search row holds the full available record. |

Keep the source with every identifier. `genealogy_match_profiles` accepts Open Archives and `riksarkivet:ID` records only, not mirrored Swedish court IDs.

## Gates

- **Distinguish identity before merging.** Compare dates, places, `birth_surname`, `data_status`, parent certainty (`father_status` / `mother_status`), and named relatives; keep ties separate. Matching tools return deterministic ordering without scores or percentages — inspect `comparison`, `conflicts_count`, and `adds` rather than assuming rank 1 is the same person.
- **Check coverage before calling a miss.** Query `genealogy_list_reference` (`topic: "sources"`, with `filter` for a country code, country name, ID, kind, or publisher) and read `applied_filters`, `notices`, and per-source statuses (`skipped` and `unavailable` are non-results). Omit `filter` for a short list, then use a source ID for its supported filters and detailed bounds. Most indexes cover one office, region, or span.
- **Interpret privacy omissions accurately.** Under the default historical privacy policy (always active over HTTP; lifted only by explicit `GENEALOGY_WITHHOLD_LIVING=false` on local stdio):
  - Historical marriages and divorces cut off at 85 years (`current_utc_year - 85`, 1942 in 2027); births and other protected indexes cut off at 100 years (`current_utc_year - 101`, 1926 in 2027), dropping undated rows.
  - `us_army_enlistments` uses the birth cutoff and leaves out cards without a reliable birth year, which includes most from before July 1940. Search by residence, then read the enlistment station separately. If a residence finds nothing, search without it, since about one card in seven has no readable county. A repeated serial number alone cannot establish identity.
  - Search US POW cards by report year and Finnish POWs by capture year. The protected US index requires a death status. The Finnish POW and US WRA indexes require an eligible birth year. WRA year filters only check overlap with 1942–1946.
  - WikiTree returns only profiles with deceased evidence (`IsLiving=0` or explicit death date/decade). Tree links and walks require `Privacy >= 35`; profiles below 50 carry `privacy_limited: true`.
  - `va_gravesites` family burial rows return the veteran's name and `veteran_death_date` only when an unambiguous deceased `Veteran (Self)` record matches the same cemetery, section, site, and niche; otherwise the veteran's name is omitted with a notice.
  - `mn_deaths` includes parents only for decedents born at least 85 years ago (1942 or earlier in 2027) and includes a spouse only when marital status is widowed.
  - `enslaved_org` withholds potentially living people in its three post-cutoff datasets (CSI Dixie, Black Virginians in Blue, Take Them In Families) and scrubs them from relatives' links.
  - `us_ssdi` never stores or returns SSNs; `issuing_state` comes from pre-June-25-2011 area prefixes only, is omitted for unassigned/randomized ranges and births from 2011-06-25 on, and can be non-geographic on 2011–2013 adult deaths with newly issued SSNs.
  - `us_census_1940` withholds lines born after the 100-year cutoff (1926 or earlier in 2027), with age over 110, low age confidence (`age_conf < -1.0`), on column-shifted pages, or matching infant-fraction heuristics; withheld household members appear only as `withheld_household_members`.
- **Guard against spelling expansion and cross-source overlap.** Read recorded names and notices: some sources return aliases, inline `{korr.: ...}` corrections (`de_ww1_casualties`), bracketed variants (`es_basque_civil_war`), word stems (`vic_*`), or sound-alike/consonant leads (`african_names`). `enslaved_org`'s SlaveVoyages subset overlaps `african_names` (flagged in `details.overlaps_source`). On `za_cape_emancipation`, `claim_compensation` is awarded per claim, not per person — never sum across rows.
- **Check pedigree gaps before stating kinship.** In `genealogy_find_common_ancestors`, check the generation limit, `open_end_count_a` / `open_end_count_b`, `relationships` (`sharing: "undetermined"` marks an open end; `link_qualifications` flags `non_biological` or `uncertain` steps), and `pedigree_collapse` (`lines_from_a` / `lines_from_b`) when a shared ancestor connects by multiple lines.

## Workflows

### Pick discovery vs matching

- Use `genealogy_find_person` for broad initial discovery across WikiTree and eligible indexes. Narrow by country, record groups (`kinds`), source IDs, or explicit event years. Only `kinds` or `sources` raises the per-source cap above ten, up to 100 divided across active sources. Continue one source in `genealogy_search_profiles` or `genealogy_search_records` using its `applied_filters` and `next_offset`.
- Use `genealogy_match_records` when you already have a WikiTree profile ID or structured person facts and want field-by-field comparisons (`agrees`, `conflicts`, `not_recorded`), `adds`, cross-archive `duplicate_records`, relative-paired Open Archives queries, and biography `already_cited` status (in ID mode). If `truncated` is true, check which search pages or groups were cut. Pass the arguments printed in a source notice to `genealogy_search_records` to read the next rows. If a notice says time ran out before a given name was searched, repeat the call with that source alone.
- For Dutch births, use `kinds: ["birth"]` in `genealogy_match_records` to include Open Archives births and baptisms. In `genealogy_find_person`, include `other` or select `openarchieven` alone to search that mixed collection. When matching, omit `kinds` to see every group.
- Use `genealogy_match_profiles` when you have an Open Archives or Swedish birth/marriage `record_id` and want to match its named people to WikiTree profiles with verified parent-child and spousal `family_corroboration`. Witness and official roles are skipped by default (`skipped_persons`); Swedish `witnessOfBaptism` prose is always skipped. A Swedish child’s patronymic or paternal surname can lead to a match without being recorded on the entry.

### Trace a WikiTree family

Read chosen candidates with `genealogy_get_profiles` (batched up to 100) and request `include: ["photos"]` for portraits and source scans. Follow `deferred_photo_ids` in batches of ten. Inspect parents, marriages, or branches with `genealogy_get_relatives`. Compare two resolved profiles with `genealogy_find_common_ancestors`: `nearest` and `relationships` are complete on every page, while `common` pages all shared ancestors nearest first. List unresolved parent slots with `include_open_ends` or inspect one branch in `genealogy_get_relatives`. If WikiTree denies gallery access, the profile remains in the batch. Treat omitted photos as unknown. Only an empty array confirms there were none.

### Query places, patronymics, and full records

- **New York place trap:** On `ny_deaths_pre1957`, passing `New York` filters to literal New York entries (with a notice); pass `NY` or omit the place filter to search all of New York State. On NYC indexes (`nyc_births`, `nyc_marriages`, `nyc_deaths`), `New York`, `New York City`, or `NYC` searches all five boroughs with a notice, while a nameless certificate lookup requires one specific borough and a single year.
- For New York State deaths, use `ny_deaths_pre1957`, `ny_deaths` for 1957–1972, then `ny_deaths_post1972`. A one-year discrepancy between a calculated age and the recorded age can still count as agreement. Read the comparison note.
- For French deaths, matchID (`fr_insee_deaths`) and Open Archives (`ins`) can repeat the same INSEE registration. Compare the full date, commune and certificate number. Multi-word surnames on `fr_insee_deaths` are filtered locally to the complete surname, advancing `next_offset` by upstream positions checked. On `fr_leonore`, both year filters refer to birth.
- For the 1940 US Census (`us_census_1940`, selected by `kinds: ["census"]`), readings cover the 48 states and DC only (no Alaska, Hawaii, Puerto Rico, or territories) and come from unchecked machine handwriting OCR (`trans-co/us-census`, CC BY 4.0). Always verify each match against `details.scan_url`, check `surname_inferred` against `name_as_read`, note that `race` comes from `race_repaired`, and expect institutional/group-quarters rosters over 40 visible lines to list only the matched scan page (`details.household_page_only`, `details.household_visible_total`).
- In the Western Australian Biographical Index, `place` searches card text that can refer to relatives. Check the subject before assigning an event. A card number can recur and a linked scan can be inaccessible.
- **NYC marriage certificates.** Use `document_number` from the match or `details.number` from the index row with its borough and year. If a name has the role `shares certificate number`, compare the dates and consult the certificate before linking a spouse.
- For `es_catalonia_trials`, try Spanish given names alongside Catalan spellings, such as José and Josep. Keep Catalan place names.
- **Regional place conventions:** Open Archives matches literal archive spellings (`'s-Gravenhage`, not `Den Haag`). `us_ssdi` matches the pre-June-25-2011 SSN `issuing_state` (state, territory, Railroad Retirement Board, or Enumeration at Entry), not place of death. `de_ww1_casualties` matches German `Ort` and `{korr.: ...}` corrections (the first 19 issues, pages 1–106, carry no date). `ro_war_dead` folds Romanian diacritics (`ă/â/î/ș/ț/ş/ţ`) and matches cemetery or campaign localities; many lists lack years. `za_cape_*` strips `Cape Colony`, `Cape of Good Hope`, and `South Africa` and matches districts, wards, farms, or origins.
- **Swedish registers and court books:** `se_births` names children without surnames, so surname queries match the father (and patronymics such as `Nilsson` or `Nilsdotter` expand to the stem); search a parent's children via `relation_type`. Women usually kept their own patronymic after marriage. `se_births` and `se_marriages` respell common plain words to `å`, `ä`, and `ö` with a notice, while other places still need Swedish letters. Follow `se_medelstad_court:<Loepnr>` and `se_vastra_harad_court:<Paragraf.Id>` hits into `genealogy_get_record` for the full multi-person court case.

### Follow an emigrant or ship manifest

Pair origin records with destination arrivals (`us_german_arrivals`, `us_italian_arrivals`, `us_russian_arrivals`, `us_irish_famine_arrivals`, `vic_*`, `qld_immigration`). Passenger lists often record only an initial or title (`MRS`), so search by surname with a birth year or ship, then compare age, ship, and month. On the four NARA indexes, copy `manifest_id` to read everyone traveling together on that manifest. For `african_names`, copy `voyage_id`.

When copying evidence from `genealogy_get_record`, follow `next_offset` even after the last person. The remaining pages can contain scan links. Reassemble `citation.links` in order before resolving scan indexes and count a relationship appearing on both endpoint pages only once.

### Search archival transcriptions

Use `genealogy_search_transcriptions` when name indexes miss or a collection is known. Narrow by archive code, then collection, then inventory using `facets`; send `query: "*"` without year filters to read full browse counts or list an inventory in page order. Record year filters target the event, whereas transcription year filters target the inventory span. Read hits in full with `genealogy_get_transcription`, and consult `genealogy_list_reference` (`topic: "search_syntax"`) for source-specific syntax. The archive directory includes repositories outside transcription search. If a listed code is rejected, try the same code in record search or repeat the transcription query without archive, collection or inventory filters.
