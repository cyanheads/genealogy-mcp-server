<div align="center">
  <h1>@cyanheads/genealogy-mcp-server</h1>
  <p><b>Research family history across WikiTree, Open Archives, and public birth, marriage, death, burial, military, court, and immigration records from Europe, Africa, the Americas, and Australia via MCP. STDIO or Streamable HTTP.</b>
  <div>12 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.7.2-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/genealogy-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/genealogy-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/genealogy-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/genealogy-mcp-server/releases/latest/download/genealogy-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22genealogy-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fgenealogy-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://genealogy.caseyjhand.com/mcp](https://genealogy.caseyjhand.com/mcp)

</div>

---

## Overview

Find a person across WikiTree's shared tree and 112 public record sources in one call, trace their family, and compare profiles against documentary evidence. The sources hold births, marriages, divorces, deaths, burials, census schedules, wills, probate, tax returns, directories, military service, war casualties, trials, prison and hospital registers, immigration, and records of enslaved and freed people, from the United States, Canada, Australia, the United Kingdom, Ireland, Sweden, Finland, France, the Netherlands, Belgium, Germany, Spain, Romania, South Africa, West Africa, and the Caribbean. Transcribed archive pages can be searched and read in full. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above.

### Tools

| Tool | Description |
|:---|:---|
| `genealogy_find_person` | Search WikiTree and eligible record sources for one name, with country, group, source, and year filters |
| `genealogy_search_profiles` | Search WikiTree by names, birth and death dates and places, gender, and parents' names |
| `genealogy_get_profiles` | Read up to 100 WikiTree profiles, with optional biographies, categories, photos and document scans |
| `genealogy_get_relatives` | Walk a profile's ancestors or descendants, or read its immediate family and marriages |
| `genealogy_find_common_ancestors` | Find shared ancestors, kinship relationships, and pedigree collapse of two WikiTree profiles, nearest first |
| `genealogy_search_records` | Search one of 112 record sources by name, event years, place, ship, or manifest/voyage ID |
| `genealogy_get_record` | Read an Open Archives record, Swedish register entry, or mirrored Swedish court case with its citation, events, relationships, and pages of people and scan links |
| `genealogy_search_transcriptions` | Search the text of transcribed Open Archives pages |
| `genealogy_get_transcription` | Read a transcribed page in full with its archive and any available inventory reference |
| `genealogy_match_records` | Compare documentary records against a WikiTree profile or structured person, grouping cross-archive copies |
| `genealogy_match_profiles` | Match people named in an Open Archives or Swedish register record to WikiTree profiles with family corroboration |
| `genealogy_list_reference` | Look up source coverage, identifiers, filter vocabularies, search syntax, and page limits |

### Sources

| Where | Records | Years |
|:---|:---|:---|
| Worldwide | WikiTree's shared family tree | — |
| Netherlands, Belgium, France, Suriname | Open Archives: archival records and transcribed pages | — |
| Americas, Africa, and Europe | Enslaved.org (42 historical datasets of enslaved people, enslavers, officials, and free people of color); SlaveVoyages African Names database of people freed from slave ships | 1508–1957 |
| United States | Births, marriages, divorces, and deaths from New York, Connecticut, New Jersey, Ohio, Missouri, Hawaii, and five more states; 1940 US Federal Census (48 states and DC); US Social Security Death Index (SSDI); veterans' deaths and burials; Second World War Army enlistments, prisoner of war reports, War Relocation Authority cards and NARA German, Irish, Italian, and Russian passenger arrivals; probate, wills, inquests, and naturalizations from Santa Clara County, California; Connecticut State Library indexes | 1631–2023 |
| Canada | Annapolis Royal parish registers, Nova Scotia births, marriages and deaths, and burials in Calgary and Winnipeg | 1702 on |
| Australia | ACT marriages, Victorian criminal trial briefs, Western Australian biographical cards, deaths, burials, inquests, wills, probate, arrivals, departures, naturalizations, land records, Boer War service, convicts, prisoners, orphanages, hospitals and relief, wards of the state, South Sea Islanders, seamen, and teachers, from Victoria, Queensland, New South Wales, Western Australia, and Canberra | 1791 on |
| Sweden | Births, marriages, and deaths; Medelstad and Västra härad district court books; Östersund prison and hospital registers; seafarers; soldiers from Jämtland and Svenskt biografiskt lexikon biographies | Varies by register |
| Finland | War victims of 1914–1922, Second World War casualties and prisoners of war | 1914 on |
| France | Légion d’honneur dossiers in Base Léonore and INSEE deaths via matchID | Dossier births vary, INSEE from 1970 |
| Ireland | Galway County Council graveyard survey, including inscriptions | 1633 on |
| United Kingdom | Digital Panopticon transportation, criminal and prison registers and judges’ reports | 1784–1925 |
| Germany | First World War casualty lists (CompGen Verlustlisten) | 1914–1919 |
| Romania | Military war-dead lists from the 1877–1878 War of Independence through WWII and POW camps | 1877–1949 |
| Belgium | Births, marriages, and deaths from Seneffe; burials in Namur | 1370 on |
| Spain | Franco-era military court cases in Catalonia; Spanish Civil War fatalities in the Basque Country | 1936–1978 |
| South Africa (Cape Colony) | Opgaaf tax returns, almanac directories, 1834 slave emancipation registers, Voortrekker emigration and marriage registers, runaway notices, and the 1779 Cape Patriots petition | 1660–1925 |

[docs/sources.md](./docs/sources.md) lists all 113 sources by ID, publisher and coverage. WikiTree and 57 record sources are live. Another 55 record sources use the optional [local mirror](#optional-local-mirror).

Most sources cover one region or office, and some hold events outside the published years. Use `genealogy_list_reference` with `topic: "sources"` for a short list of IDs, kinds, groups, countries, years, publishers, access and mirror readiness. Add `filter` with a source ID, country, kind or publisher to see the full description, filters, links, snapshot counts and verified event-year bounds. `privacy_year_to` gives the event-year cutoff where one applies.

## Capability reference

The [genealogy-guide](skills/genealogy-guide/SKILL.md) walks through tracing a family, checking a relationship against archival records, and following a transcription back to its source. MCP clients can read it at `skill://genealogy-guide/SKILL.md`.

Each structured name or place filter needs at least one letter or digit. Leave unknown fields blank. Use `query` for Open Archives expressions.

### `genealogy_find_person` <sub>tool</sub>

- Supply `first_name` or `last_name`. Optional `birth_year` and `death_year` derive per-source event windows (±2 years for birth, death, and burial; `birth_year + 10` on for marriage/divorce; `death_year - 2` onward for probate/estate; full lifespan ±2 years for arrivals, service, courts, and Open Archives; plus `birth_year_from`/`birth_year_to` ±2 where non-sparse). Explicit `year_from`/`year_to` replace derived event years on record sources while WikiTree stays on life years
- Narrow with two-letter `country` (scopes record sources; WikiTree stays worldwide), `place` (WikiTree birthplace or index-specific location), `kinds` (`birth`, `marriage`, `death`, `probate`, `census`, `migration`, `court`, `military`, `other`; skips WikiTree), or `sources` (exact source IDs). `limit` defaults to 5 per source, capped at 10 unfiltered or up to 100 divided across selected active sources when `kinds` or `sources` is set
- Sources outside `country` are counted in a notice. Each selected source reports `status` (`ok`, `skipped`, or `unavailable`), `applied_filters`, `has_more`, and `next_offset` to continue in `genealogy_search_profiles` or `genealogy_search_records`. For a birth year from 1940 on, WikiTree searches without `birth_year` when `death_year` or `place` can still narrow it, otherwise reports `skipped` as `birth_date_restricted`. Fails as `name_required`, `empty_term`, `reversed_years`, or `conflicting_filters`

---

### `genealogy_search_profiles` <sub>tool</sub>

- Supply `first_name` or `last_name`. Supply both `last_name` and `last_name_current` to search birth and current surnames respectively. The default then becomes `strict`. An explicit `last_name_match` takes precedence. Narrow the search with `real_name` (preferred given name), a birth or death year or date (`YYYY` or `YYYY-MM-DD`, with trailing `-00` or `-00-00` placeholders stripped) or place, `gender`, or a parent’s name. WikiTree compares dates by year, so a `YYYY-MM` date searches its year, with a notice. `date_spread_years` (1–20), `last_name_match`, `skip_variants`, `century_typo`, `date_include`, and `sort` tune matching
- Up to 100 profiles per page (default 10), continued with `next_offset`; `total` is omitted when the privacy policy may have withheld matches. Summary rows include `birth_surname` when the birth and shown surnames differ, and `data_status` for disclosed dates or places marked `guess`, `before`, or `after`
- Fails as `search_name_required`, `empty_term`, `rate_limited`, or `birth_date_restricted` for a `birth_date` from 1940 on, which WikiTree searches only for logged-in members; `death_date` has no such limit

---

### `genealogy_get_profiles` <sub>tool</sub>

- Pass up to 100 numeric IDs, page names such as `Clemens-1`, or profile links. Merged keys resolve to the surviving visible profile. Each returned profile pairs the original `requested_id` with its canonical ID. Keys past 100 appear in `deferred_ids` and misses in `not_found`
- Profiles carry structured names and aliases, dates and places with WikiTree's `data_status` qualifications, gender, and parent IDs with `father_status` / `mother_status` certainty (`non_biological`, `uncertain`, `confident`, `confirmed_with_dna`). `photo_url` links to the main image when available. `include: ["biography", "categories", "photos"]` adds wiki markup, category titles and image lists. `type: "source"` marks a document scan. Categories and photos each cover the first ten distinct visible profiles. Use `deferred_category_ids` and `deferred_photo_ids` for the rest. A denied gallery or category list is omitted with guidance. An empty list means WikiTree confirmed the list was empty.

---

### `genealogy_get_relatives` <sub>tool</sub>

- For `ancestors` or `descendants`, `generations` defaults to 3 and can reach 25 or 10 respectively. For `family`, omit `generations` or pass 1 to read parents, siblings, spouses, children and marriages with `data_status`.
- Up to 1,000 relatives per page (default 25), continued with `next_offset`. Rows carry `father_status` / `mother_status` when supplied, `birth_surname` when distinct, and uncertain `data_status`. `open_ends` lists parent slots the source or the privacy policy leaves unresolved, and a missing or withheld starting profile returns `found: false`. Fails as `pedigree_permission_denied`, the retryable `walk_incomplete`, or the retryable `walk_deadline` if a walk exceeds its 45-second budget
- With historical privacy enabled, family and descendant pages always explain that potentially living relatives are excluded. An empty page past the end points back to offset zero

---

### `genealogy_find_common_ancestors` <sub>tool</sub>

- Two profile keys, `a` and `b`, each searched up to 25 generations back (default 10), returning 25 `common` shared ancestors per page (up to 2,000, continued with `next_offset`; every page repeats both walks). Equivalent keys return `same_profile: true`
- `nearest` holds all ties for the shortest combined distance on every page with `line_from_a` / `line_from_b` descent steps (`link_status` when supplied). `relationships` derives gender-neutral kinship labels (`direct_ancestor`, `sibling`, `avuncular`, `cousin`, with `sharing: "full" | "half" | "undetermined"` and `link_qualifications` for `non_biological` or `uncertain` steps). `pedigree_collapse: true` (plus `lines_from_a` / `lines_from_b` counts) flags any shared ancestor reached by multiple published lines
- `open_end_count_a` / `open_end_count_b` count unresolved parent slots (`include_open_ends: true` lists them). Fails as `pedigree_permission_denied`, `walk_incomplete`, or `walk_deadline`

---

### `genealogy_search_records` <sub>tool</sub>

- One `source` per call with a name and inclusive `year_from` / `year_to` on the event, plus source-supported filters (`birth_year_from`/`birth_year_to`, `place`, `birth_place`, `ship`, `relation_type`, NYC `soundex` and `certificate_number`, `african_names` `voyage_id`, NARA `manifest_id` on `us_german_arrivals`/`us_italian_arrivals`/`us_russian_arrivals`/`us_irish_famine_arrivals`, and Open Archives `query`, `archive_code`, `source_type`, `event_place`, `country`, `sort`). `voyage_id`, `manifest_id`, Open Archives `query`, and a borough-and-single-year NYC `certificate_number` work without a name
- Pages up to 100 rows for Open Archives and 100–2,000 for other sources (caps in `genealogy_list_reference` `topic: "limits"`), continued with `next_offset`. Rows from Open Archives, `se_births`, `se_marriages`, `se_medelstad_court`, and `se_vastra_harad_court` carry a `record_id` for `genealogy_get_record`. Place filters accept trailing states/countries, while `ny_deaths_pre1957` treats `New York` as a recorded place entry (use `NY` or omit `place` for the whole state)
- Hyphens within names work as spaces in Open Archives and in Socrata given names. In an Open Archives `query`, `Jansen -Piet` excludes Piet. Event-year filters omit undated entries. For Open Archives, remove years and pass `sort: 4` to see those first
- On `nyc_marriages`, the page and total count registered people matching the search. Other names on the certificate appear in `persons`. Check the role before inferring a spouse. `shares certificate number` marks ambiguous entries, and a notice identifies incomplete lookups
- On `nyc_deaths`, `ny_deaths` and `ny_deaths_post1972`, explicit birth-year filters use the range estimated from age at death and exclude unknown ages. Discovery and matching retain rows with unknown ages
- On `fr_insee_deaths`, search by city, `department:75` or `country:France` in `place` or `birth_place`. Multi-word surnames are filtered locally to the complete surname, advancing `next_offset` by upstream positions checked. The anonymous [matchID API](https://matchid.io/link-api) limits requests and exposes the first 10,000 matches. Its INSEE data overlaps Open Archives code `ins`. Check the certificate, date and place before counting two results as independent evidence.
- Fails as `name_required`, `conflicting_filters`, `reversed_years`, `empty_term`, `unsupported_filter`, `years_outside_coverage`, `years_outside_privacy`, `unsupported_place`, `certificate_scope_required`, `unknown_reference_value`, `page_out_of_range`, `mirror_disabled`, `mirror_not_ready`, `upstream_timeout`, or `mirror_timeout`

---

### `genealogy_get_record` <sub>tool</sub>

- Pass `archive_code:identifier` or an Open Archives URL (including older `openarch.nl` paths and `show.php?archive=…&identifier=…` links), `riksarkivet:ID` or register URL (`se_births`, `se_marriages`), or `se_medelstad_court:<Loepnr>` / `se_vastra_harad_court:<Paragraf.Id>` for mirrored Swedish district court books
- `persons` and `citation.links` share `offset` and `limit` (default 100 each). Follow `next_offset` until absent, even if one list is empty. `persons_total` and `links_total` count the complete lists. A relation crossing pages appears with both endpoints
- `attributes` and `citation.source_metadata` keep extra fields and originals changed by normalization. `citation.scans` links scan metadata to positions in the complete link list. An unknown ID returns `found: false` with `guidance`. Mirrored court lookups fail as `mirror_disabled` or `mirror_not_ready` when the mirror is unavailable

---

### `genealogy_search_transcriptions` <sub>tool</sub>

- Full-text `query` with quoted phrases and `*` / `?` wildcards. Curly quotes are normalized, hyphenated or punctuation-joined words are searched as phrases (with a notice offering the joined spelling), and punctuation-only inputs other than `*` return zero matches without querying upstream. Narrow by case-insensitive `archive_code`, then `archive_number`, then `inventory_number` (each needs the one before), and by `year_from` / `year_to` on the inventory span
- Up to 100 matching pages per call within a 10,000-result window; `total_is_lower_bound` flags a count at that ceiling, snippets keep the source's emphasis markers, and `facets` summarizes counts at the next narrower scope (`archive`, `collection`, or `inventory`, using full browse counts when `query` is `*` without year filters)
- A listed archive can reject transcription searches. On `transcription_archive_unavailable`, try `genealogy_search_records` with the same archive code or drop all three archive filters.

---

### `genealogy_get_transcription` <sub>tool</sub>

- `id` or canonical page link from a `genealogy_search_transcriptions` hit
- The full page `text`, the holding `archive` (code, name, ISIL), `archive_number`, an `inventory` reference when supplied, page number, and `scan_url` when the source supplies one; an unknown ID returns `found: false`

---

### `genealogy_match_records` <sub>tool</sub>

- Supply a WikiTree `id` or a structured `person`, with optional `country`, `kinds`, `sources` (record sources only), and `limit` (default 25, max 100). Up to three surnames are searched. Birth indexes use the birth surname. Outside Open Archives, shorter given names and recorded alternatives can recover a record missing a middle name. They run after the full name, and a source notice lists any that time ruled out
- Open Archives searches include paired relatives, undated entries and a supplemental lookup when the birth year is known. Up to ten regular and twenty additional birth-year records are read in full. If `truncated` is true, check the result limit for omitted groups and source notices for unread rows. Each notice carries the `genealogy_search_records` arguments that read the next ones
- Within Open Archives, `kinds` filters events. For example, `birth` includes baptisms and `death` includes burials. `other` selects remaining registrations and unclassified events. Omit `kinds` to include the full mix. A country filter keeps extra birth-year records only when the record or a country-scoped search confirms the country
- Returns `matches` ordered deterministically by fewest conflicts, most agreements, exact birth or death date agreement, earliest event date, source, and ID (no scores or percentages). Each entry carries `comparison` (`agrees`, `conflicts`, `not_recorded`), `adds`, cross-archive `duplicate_records`, and `already_cited` in `id` mode, alongside per-source `sources` accounting. Use `document_number` on each entry or copy to identify its certificate, registration or file where available. For a parent, a newly identified child goes in `adds` without a conflict. A missing or withheld WikiTree `id` returns `found: false`
- A one-year difference between a recorded age and an age calculated from precise dates counts as agreement with a note showing both ages. A recorded birth date takes precedence over an estimate.
- Fails as `subject_required`, `conflicting_subject`, `name_required`, `empty_term`, `reversed_years`, `conflicting_filters`, `upstream_timeout`, or `rate_limited`

---

### `genealogy_match_profiles` <sub>tool</sub>

- Pass an Open Archives or Swedish `riksarkivet:ID` `record_id` (same formats as `genealogy_get_record`; not mirrored court IDs), optional `include_witnesses` (default `false`), and `limit` candidates per person (default 5, max 10). Searches up to 12 people by role priority under a shared 45-second WikiTree deadline, reporting excluded roles in `skipped_persons` (Swedish `witnessOfBaptism` prose is always skipped) and overflow in `deferred_persons`
- For a Swedish child without a recorded surname, the search can try both a patronymic and the father’s surname. Treat those as search terms, not recorded facts
- Returns per-person WikiTree `candidates` ordered deterministically by fewest conflicts, family-link corroboration, most agrees, and numeric ID (no scores or percentages), plus `unmatched` and connected `family_corroboration` groups verified via returned `Father`/`Mother` IDs and one batched spousal check under active privacy rules. An unknown or withheld record returns `found: false`
- Both matching tools keep the names as recorded. A spelling note marks agreement on a variant given name. Check dates and relationships before identifying the person
- Fails as `invalid_identifier`, `unknown_reference_value`, `upstream_timeout`, `upstream_unavailable`, or `rate_limited`

---

### `genealogy_list_reference` <sub>tool</sub>

- One `topic` per call: `sources`, `identifiers`, `privacy_levels`, `dates`, `archives`, `source_types`, `relation_types`, `search_syntax`, or `limits`
- `sources` lists coverage in brief. Add `filter` for details such as `as_of`, supported filters, and `loaded_rows` for mirrored indexes. `archives` and `source_types` come from Open Archives, cached for a day, and fall back to the last good copy with a notice while unavailable. `limits` gives each tool's default and maximum caps (including `genealogy_match_records` and `genealogy_match_profiles`) and each record source's page cap
- `filter` keeps one country's `sources` when it is a country code or name, otherwise matching `sources`, `archives`, or `source_types` ignoring case and accents. Fails as `unsupported_filter` with any other topic

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Genealogy-specific:

- Live reads from WikiTree, Open Archives, matchID, the Swedish National Archives, Public Record Office Victoria, Queensland State Archives (14 sources across 55 indexes), and open-data portals in the United States, Canada, Australia, Belgium, and Catalonia, with no API keys. Nothing WikiTree returns is kept after the request
- Optional mirror of 55 more indexes, built and refreshed by a separate CLI and served from verified per-source SQLite snapshots (see [Optional local mirror](#optional-local-mirror))
- Historical privacy policy, on by default (always enforced on HTTP; lifted only by `GENEALOGY_WITHHOLD_LIVING=false` on stdio):
  - Marriages and divorces on protected indexes cut off at 85 years (`current_utc_year - 85`, `1942` in 2027); births and other protected indexes cut off at 100 years (`current_utc_year - 101`, `1926` in 2027), dropping unknown years
  - US prisoner of war reports require a status recording death. WRA and Finnish prisoner records require an eligible birth year. A WRA year filter checks the collection span (1942–1946), since the cards supply no personal internment date.
  - WikiTree returns only profiles with evidence of death (`IsLiving=0` or explicit death date/decade); public-tree links and pedigree walks require `Privacy >= 35`, and profiles below 50 carry `privacy_limited: true`
  - `va_gravesites` family rows return veteran names and `veteran_death_date` only when verified against an unambiguous deceased `Veteran (Self)` record at the same gravesite and niche
  - `mn_deaths` includes parents only for decedents born at least 85 years ago (`1942` or earlier in 2027) and includes a spouse only when marital status is widowed
  - `enslaved_org` withholds potentially living people in its three post-cutoff datasets (CSI Dixie, Black Virginians in Blue, Take Them In Families) and scrubs them from relatives' links
  - `us_ssdi` discards Social Security Numbers in memory and never persists or returns them; `issuing_state` derives only from pre-June-25-2011 3-digit area prefixes, omits unassigned/randomized ranges and births from 2011-06-25 on, and carries a randomization caveat for 2011–2013 adult deaths
  - `us_census_1940` withholds lines under the 100-year birth cutoff (`1926` or earlier in 2027), with age over 110, low age confidence (`age_conf < -1.0`), on column-shifted pages, or matching infant-fraction heuristics, counting withheld household members only in `withheld_household_members`
- WikiTree's [App Policies](https://www.wikitree.com/wiki/Help:App_Policies), [Terms of Service](https://www.wikitree.com/about/terms.html), and [Acceptable Use Policy](https://www.wikitree.com/about/acceptable-use.html) cover downstream use: link back to WikiTree, follow its session retention rules, and keep its biographies off external sites. For Open Archives, cite the holding archive ([attribution guidance](https://www.openarchieven.nl/help/item.php/387?lang=en)); its [OAI-PMH metadata](https://www.openarchieven.nl/api/docs/oai-pmh/) is CC0, and scans and viewers follow each provider's terms
- Biographies, remarks, snippets, and transcriptions are third-party text returned as evidence, and can name other people

Agent-friendly output:

- Provenance in results: `source`, publisher and dataset or collection links, snapshot `as_of` dates, and dates at source precision (`raw` text beside whichever `year`, `month`, and `day` are known)
- Per-source outcomes: `genealogy_find_person` reports `ok`, `skipped`, or `unavailable` with a `reason` for each source, so one failing index never hides the rest
- Misses as data: unknown IDs return `found: false` with `guidance`, batch reads list `not_found` and `deferred_ids`, and failures carry a typed `reason` with a recovery hint
- `content[]` carries the same JSON as `structuredContent`, followed by links to the cited sources

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http genealogy-mcp-server https://genealogy.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add genealogy-mcp-server -- npx -y @cyanheads/genealogy-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "genealogy-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/genealogy-mcp-server"]
    }
  }
}
```

The 55 mirrored indexes need a local mirror and `GENEALOGY_MIRROR_ENABLED=true` (see [Optional local mirror](#optional-local-mirror)). For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `GENEALOGY_MIRROR_ENABLED` | Search the 55 mirrored indexes. Set `true` once the mirror CLI has built a snapshot. | `false` |
| `GENEALOGY_MIRROR_PATH` | Absolute mirror directory shared by the server and mirror CLI. A leading `~/` expands to the user’s home directory. | `~/.genealogy-mcp-server/mirror` (`/var/lib/genealogy-mcp-server` in Docker) |
| `GENEALOGY_WITHHOLD_LIVING` | Historical privacy policy. Only an explicit `false` over stdio lifts it; HTTP always applies it. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | HTTP endpoint path. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Optional local mirror

The mirror holds 55 indexes.

- **United States:** thirteen state and VA indexes from Reclaim the Records on the Internet Archive, New York’s 1973–2017 deaths among them, wartime POW and WRA records, Army enlistment cards (`us_army_enlistments`), four NARA passenger arrival indexes (`us_german_arrivals`, `us_irish_famine_arrivals`, `us_italian_arrivals`, `us_russian_arrivals`, compiled by NARA / Balch Institute, Temple University Center for Immigration Research), the US Social Security Death Index (`us_ssdi`, May 2013 Death Master File), and the 1940 US Federal Census (`us_census_1940`, Transcription Collective CC BY 4.0 handwriting readings paired with NARA T627 scans and district metadata across the 48 states and DC)
- **Europe:** eight Swedish National Archives datasets (SBL biographies, deaths, seafarers, Jämtland soldiers, Medelstad and Västra härad district court books, Östersund prison and hospital registers), German WWI casualty lists (`de_ww1_casualties`, CompGen, CC0 1.0), Romanian Ministry of National Defence war-dead workbooks (`ro_war_dead`, `OGL-ROU-1.0`), and Basque Civil War fatalities (`es_basque_civil_war`, Gogora / Open Data Euskadi, CC BY 4.0)
- **British and Irish records** include Galway burials (Galway County Council, CC BY 4.0) and five Digital Panopticon registers. Transportation and judges’ reports use CC BY 4.0. The habitual criminal register and both Middlesex datasets use **CC BY-NC 4.0**.
- **France and Finland** supply Base Léonore (Archives nationales, Licence Ouverte 2.0), WarSampo and WarVictimSampo (CC BY 4.0). The Léonore export gives birth dates. It does not date the awards.
- **Africa, Americas, and Australia:** seven Cape Colony CHDR v1.2 indexes from LEAP, Stellenbosch University (CC BY 4.0; `za_cape_runaways` is `CC BY-NC-SA 4.0`, non-commercial, ShareAlike), Enslaved.org (`enslaved_org`, Matrix, Michigan State University, CC BY 4.0), SlaveVoyages African Names (`african_names`), Western Australian Biographical Index cards (State Library of Western Australia, CC BY 4.0), and two Museums of History NSW indexes (`nsw_estates`, `nsw_convicts`)

A build streams verified files into per-source SQLite stores, keeps only projected fields, checks integrity and counts, and publishes one atomic generation. Every returned mirror row stamps `details.publisher` at read time alongside `details.release`. `us_ssdi` (~8–9.5 GB for 87.7 million rows) and `us_census_1940` (~11 GB for ~104 million eligible rows from ZSTD Parquet and NARA S3 district metadata) use compact columnar SQLite stores with dedicated query workers. Under the default protected policy, a full build reads 266 reviewed file entries (253 distinct files, about 13.8 GB in January 2027). Plan disk for all stores, a replacement build during refresh, and SQLite working files.

Rebuilds are selective per source: `mirror:init` and `mirror:refresh` keep unchanged verified stores by reference and rebuild only added, updated, or cutoff-rolled sources. When an upgrade adds sources, the published snapshot keeps serving the ones it has until you run `init` again.

With the package installed globally, manage it with the mirror CLI:

```sh
npm install -g @cyanheads/genealogy-mcp-server
genealogy-mcp-server-mirror init      # build the first snapshot (or newly added sources)
genealogy-mcp-server-mirror verify    # check every published source store
genealogy-mcp-server-mirror refresh   # pick up changed release files or the next year past the privacy cutoff
```

From a checkout, run `bun run build`, then `bun run mirror:init`, `mirror:verify`, or `mirror:refresh`. The server only reads the published snapshot; set `GENEALOGY_MIRROR_ENABLED=true` in its environment and give the server and the CLI the same `GENEALOGY_MIRROR_PATH`.

A snapshot matches one privacy setting. For private stdio research with `GENEALOGY_WITHHOLD_LIVING=false`, build a separate mirror directory under that same setting (301 file entries, 288 distinct files, about 15.0 GB in January 2027) and point that client at it.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher to build, and Node.js v24+ to run the built server.

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/genealogy-mcp-server.git
  cd genealogy-mcp-server && bun install
  cp .env.example .env
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 127.0.0.1:3010:3010 ghcr.io/cyanheads/genealogy-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/genealogy-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/genealogy-mcp-server:latest"]`. To build locally, `docker build -t genealogy-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

For the mirror, keep it on a named volume and run the CLI from the same image:

```sh
docker volume create genealogy-mirror
docker run --rm -v genealogy-mirror:/var/lib/genealogy-mcp-server \
  ghcr.io/cyanheads/genealogy-mcp-server:latest bun dist/services/mirror/mirror-cli.js init
docker run --rm -p 127.0.0.1:3010:3010 -v genealogy-mirror:/var/lib/genealogy-mcp-server \
  -e GENEALOGY_MIRROR_ENABLED=true ghcr.io/cyanheads/genealogy-mcp-server:latest
```

Swap `init` for `verify` or `refresh` to maintain it.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`). Twelve read-only tools. |
| `src/services/genealogy` | Discovery, record/profile matching, record-source routing, source descriptors, and shared schemas. |
| `src/services/wikitree` | WikiTree search, profile reads, privacy filtering, and pedigree walks. |
| `src/services/open-archives` | Open Archives records, transcriptions, and reference lists. |
| `src/services/matchid` | Live searches of the French INSEE death index. |
| `src/services/socrata` | US, Canadian, Australian, and Catalan indexes on Socrata open-data portals. |
| `src/services/riksarkivet` | Swedish birth and marriage registers. |
| `src/services/prov` | Public Record Office Victoria indexes. |
| `src/services/queensland` | Queensland State Archives indexes. |
| `src/services/odwb` | Belgian indexes on the Opendatasoft portal. |
| `src/services/mirror` | Mirror ingestion (CSV, JSON, BIFF8, Parquet, ZIP), per-source SQLite snapshots, query workers, and the mirror CLI. |
| `src/config` | Server-specific environment variable parsing. |
| `tests/` | Provider, privacy, and mirror tests. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools and resources in the `createApp()` arrays in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
