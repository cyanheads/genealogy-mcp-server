<div align="center">
  <h1>@cyanheads/genealogy-mcp-server</h1>
  <p><b>Search WikiTree family trees, Open Archives records and transcriptions, and vital, burial, probate, and migration indexes from North America, Europe, and Australia via MCP. STDIO or Streamable HTTP.</b>
  <div>10 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.4.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/genealogy-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/genealogy-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/genealogy-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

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

Family history research across WikiTree's shared tree, Open Archives records and transcriptions, and vital, burial, probate, military, and migration indexes from the United States, Canada, Australia, Sweden, Belgium, and Spain. Search all sources for a person in one call, read WikiTree profiles and walk their ancestors, descendants, and immediate family, find the common ancestors of two profiles, and look for documentary evidence in archival records. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above.

### Tools

| Tool | Description |
|:---|:---|
| `genealogy_find_person` | Search WikiTree and every eligible record source for one name, with a separate outcome per source |
| `genealogy_search_profiles` | Search WikiTree by names, birth and death dates and places, gender, and parents' names |
| `genealogy_get_profiles` | Read up to 100 WikiTree profiles, with optional biographies and categories |
| `genealogy_get_relatives` | Walk a profile's ancestors or descendants, or read its immediate family and marriages |
| `genealogy_find_common_ancestors` | Find the shared ancestors of two WikiTree profiles, nearest first |
| `genealogy_search_records` | Search one of 62 record sources by name, event years, and place |
| `genealogy_get_record` | Read an Open Archives record or Swedish register entry with its citation, events, people, relationships, and scan links |
| `genealogy_search_transcriptions` | Search the text of transcribed Open Archives pages |
| `genealogy_get_transcription` | Read a transcribed page in full with its archive and any available inventory reference |
| `genealogy_list_reference` | Look up source coverage, identifiers, filter vocabularies, search syntax, and page limits |

### Sources

Sixty-three sources: 45 are read live with no API keys, and 18 come from an optional [local mirror](#optional-local-mirror).

| Where | Records | Live | Local mirror |
|:---|:---|:---|:---|
| Worldwide | Family tree | `wikitree` | — |
| Netherlands, Belgium, France, Suriname | Archival records and transcribed pages | `openarchieven` | — |
| United States | Deaths | `ny_deaths` 1957–1972, `nyc_deaths` 1862–1948, `ct_deaths` 1897–2001, `macoupin_deaths` 1877–1915 | `ny_deaths_pre1957` 1880–1956, `nj_deaths` 2001–2017, `mn_deaths` 2011–2020, `hi_deaths` 1909–2023, `ne_deaths` 1956–1968, `vt_deaths` 2008–2020, `mo_deaths` 1968–2022 |
| | Births | `nyc_births` 1855–1909, `macoupin_births` 1857–1915 | `oh_births` 1908–2020, `mo_births` 1910–2022, `sd_births` to 1919 |
| | Marriages and divorces | `ct_marriages` 1897–2001, `nyc_marriages` 1866–1937, `ct_divorces` 1655–1953, `macoupin_marriages` 1829–1915 | `hi_marriages` 1909–2023 |
| | Veterans | `va_gravesites` (VA national cemeteries) | `va_birls` (VA veteran deaths, to 2023) |
| | Courts, probate, and citizenship | `santa_clara_inquests` 1891–1949, `santa_clara_probate` 1850–1970, `santa_clara_wills` 1900–1980, `santa_clara_naturalizations` 1850–1934, `ct_library_index` 1631–1953 | — |
| Canada | Births, marriages, and deaths | `ns_births` 1823–1938, `ns_marriages` 1763–1954, `ns_deaths` 1862–1974 | — |
| | Burials | `calgary_burials`, `winnipeg_burials` | — |
| Australia | Deaths, burials, and inquests | `act_deaths` 1930–1996, `canberra_burials` 1913–2024, `vic_inquests` 1840–1986, `qld_deaths` 1878–2016, `qld_inquests` 1859–1905 | — |
| | Wills and probate | `vic_probate` 1841 on, `qld_wills` 1857–1940 | `nsw_estates` 1880–1939 |
| | Arrivals, departures, and citizenship | `vic_arrivals` 1852–1923, `vic_assisted_immigrants` 1839–1871, `vic_departures` 1852–1923, `qld_immigration` 1848–1972, `qld_naturalizations` 1851–1913 | — |
| | Convicts, prisoners, wards, and teachers | `vic_prisoners` 1850–1948, `vic_wards` 1864–1923, `vic_teachers` 1863–1959 | `nsw_convicts` 1791–1875 |
| Sweden | Births, marriages, and deaths | `se_births` 1632–1926, `se_marriages` 1636–1926 | `se_deaths` 1600–1951 |
| | Seafarers and soldiers | — | `se_seafarers` 1739–1950, `se_soldiers` 1645–1901 |
| Belgium | Births, marriages, deaths, and burials | `be_seneffe_births` 1370–2004, `be_seneffe_marriages` 1378–2004, `be_seneffe_deaths` 1422–2008, `be_namur_burials` 1829 on | — |
| Spain | Franco-era military trials in Catalonia | `es_catalonia_trials` 1936–1978 | — |
| West Africa and the Caribbean | People freed from slave ships | — | `african_names` 1819–1845 |

Years are the published spans, and most sources cover one region or office rather than the whole country. Some indexes contain events outside those dates. `genealogy_list_reference` with `topic: "sources"` describes each source's coverage and gaps, verified event-year bounds in `searchable_year_from` and `searchable_year_to` where known, publisher, dataset link, filters, and mirror readiness. `privacy_year_to` gives the active cutoff for sources that can name living people.

## Capability reference

The [genealogy-guide](skills/genealogy-guide/SKILL.md) walks through tracing a family, checking a relationship against archival records, and following a transcription back to its source. MCP clients can read it at `skill://genealogy-guide/SKILL.md`.

### `genealogy_find_person` <sub>tool</sub>

- Supply `first_name` or `last_name`. Birth, death and burial indexes search within two years of the applicable event year; when only the other life year is supplied, death and burial indexes lower-bound at `birth_year - 2` and birth indexes upper-bound at `death_year + 2`. Probate and estate indexes start two years before `death_year` and stay open afterwards. Indexes that record birth years or ages also apply `birth_year_from` / `birth_year_to` (±2 years). Open Archives and arrival, service, and court records search from two years before `birth_year` through two years after `death_year`, leaving either end open when omitted. Marriage and divorce searches start ten years after the supplied birth year (minimum age twelve, with two years of birth-year tolerance), or at the index’s later verified start. Discovery skips that index if the resulting window is empty. The optional `place` scopes the WikiTree birthplace or the index-specific location; a place naming a source's whole state or country searches that source without a place filter and says so. A two-letter `country` scopes record sources while WikiTree stays worldwide.
- `limit` matches per source, 5 by default and capped at 10. Each source reports its own `status` (`ok`, `skipped` outside its country or years, or `unavailable`, which covers outages, rejected requests, and mirror sources that are off or not built). An `ok` source carries `has_more`, its `next_offset` while it has more, and the `applied_filters` to continue in `genealogy_search_profiles` or `genealogy_search_records`, and the top-level `has_more` says whether any source has more. WikiTree searches a birth year from 1940 on only for logged-in members: with a `death_year` or `place` to narrow by, discovery searches WikiTree without the birth year and says so in a notice, and otherwise it reports WikiTree `skipped` as `birth_date_restricted`

---

### `genealogy_search_profiles` <sub>tool</sub>

- Supply `first_name` or `last_name`. Narrow the search with `real_name` (preferred given name), `last_name_current`, a birth or death year or date (`YYYY` or `YYYY-MM-DD`, with trailing `-00` or `-00-00` placeholders stripped) or place, `gender`, or a parent’s name. WikiTree compares dates by year, so a `YYYY-MM` date searches its year, with a notice. `date_spread_years` (1–20), `last_name_match`, `skip_variants`, `century_typo`, `date_include`, and `sort` tune matching
- Up to 100 profiles per page (default 10), continued with `next_offset`; `total` is omitted when the privacy policy may have withheld matches. Summary rows include `birth_surname` when the birth and shown surnames differ, and `data_status` for disclosed dates or places marked `guess`, `before`, or `after`
- Fails as `search_name_required`, `rate_limited`, or `birth_date_restricted` for a `birth_date` from 1940 on, which WikiTree searches only for logged-in members; `death_date` has no such limit

---

### `genealogy_get_profiles` <sub>tool</sub>

- Pass up to 100 numeric IDs, page names such as `Clemens-1`, or profile links. Merged keys resolve to the surviving visible profile. Each returned profile pairs the original `requested_id` with its canonical ID. Keys past 100 appear in `deferred_ids` and misses in `not_found`
- Profiles carry structured names and aliases, dates and places with WikiTree's `data_status` qualifications, gender, and parent IDs with `father_status` / `mother_status` certainty (`non_biological`, `uncertain`, `confident`, `confirmed_with_dna`). `include: ["biography", "categories"]` adds wiki-markup biographies and category titles; categories cover the first 10 distinct profiles and list the rest in `deferred_category_ids`

---

### `genealogy_get_relatives` <sub>tool</sub>

- `direction`: `ancestors` (up to 25 generations), `descendants` (up to 10), or `family` (parents, siblings, spouses, children, and marriages with `data_status`); `generations` defaults to 3
- Up to 1,000 relatives per page (default 25), continued with `next_offset`. Rows carry `father_status` / `mother_status` when supplied, `birth_surname` when distinct, and uncertain `data_status`. `open_ends` lists parent slots the source or the privacy policy leaves unresolved, and a missing or withheld starting profile returns `found: false`. Fails as `pedigree_permission_denied`, the retryable `walk_incomplete`, or the retryable `walk_deadline` if a walk exceeds its 45-second budget

---

### `genealogy_find_common_ancestors` <sub>tool</sub>

- Two profile keys, `a` and `b`, each searched up to 25 generations back (default 10)
- `common` pages the shared visible ancestors, nearest combined distance first and then by ID: 25 per page by default, up to 2,000, continued with `next_offset`, with `common_total` counting them all. Each carries `generations_from_a` and `generations_from_b`, and a starting profile on the other’s verified ancestor path has distance zero on its own side. `nearest` holds all ties for the shortest combined distance on every page, with `line_from_a` and `line_from_b` descent steps (including `link_status` when supplied). `open_end_count_a` / `open_end_count_b` count the gaps; `include_open_ends: true` lists them as `open_ends_a` / `open_ends_b`. Every page repeats both walks, so page a deep comparison with a larger `limit`. Equivalent keys return `same_profile: true` with empty `common` and `nearest`. Fails as `pedigree_permission_denied`, `walk_incomplete`, or `walk_deadline`

---

### `genealogy_search_records` <sub>tool</sub>

- One `source` per call with a name and inclusive `year_from` / `year_to` on the event. Sources add the filters their records support: `birth_year_from` / `birth_year_to`, `place` (an event town, parish, cemetery, or residence, with an optional trailing state or country), `ship` on passenger, seafarer, convict, and slave ship records, and `birth_place`. `topic: "sources"` lists each source's filters and what its `place` matches
- Name matching follows the source and is described in `topic: "search_syntax"`. Accents and punctuation are folded, recorded aliases match on the Victorian, Queensland, New South Wales, and Swedish sources that hold them, and `african_names` also matches spellings that sound alike
- NYC indexes also take `soundex`, and a `certificate_number` with a single year and specific borough in place of a name. `african_names` takes a `voyage_id`, which lists a whole voyage without a name. `se_births` takes `relation_type` to search by a parent. Open Archives takes a `query` expression in place of a name, and `archive_code`, `source_type`, `relation_type`, `event_place`, `birth_place`, `country`, and `sort`
- Pages up to 100 rows for Open Archives and 700–2,000 for the other sources (each cap in `genealogy_list_reference` `topic: "limits"`), continued with `next_offset`. Open Archives accepts exact Dutch roles and known English aliases. It preserves the Dutch citation and includes `role_en` and `event_type_en` in `details` when a translation is available. Rows from Open Archives, `se_births`, and `se_marriages` carry a `record_id` for `genealogy_get_record`. The Open Archives `total` counts person entries, so several hits can share one record
- Fails as `name_required`, `conflicting_filters`, `reversed_years`, `empty_term`, `unsupported_filter`, `years_outside_coverage`, `years_outside_privacy`, `unsupported_place`, `certificate_scope_required`, `unknown_reference_value`, `page_out_of_range`, `mirror_disabled`, or `mirror_not_ready`

---

### `genealogy_get_record` <sub>tool</sub>

- Pass the `archive_code:identifier` key or the canonical record URL from Open Archives, or `riksarkivet:ID` or the register URL for a Swedish birth or marriage. Archive codes accept mixed case. An Open Archives URL may end in `/nl`, `/en`, `/de`, or `/fr`
- The citation (institution, archival reference including `book`, `document_number`, and `folio`, scan links), the event and any `additional_events`, people with roles, `age`, `profession`, `residence`, decoded `remarks`, and raw attributes, and their relationships. Dutch terms keep their source value beside an English `label_en` where one is known; an unknown ID returns `found: false` with `guidance`

---

### `genealogy_search_transcriptions` <sub>tool</sub>

- Full-text `query` with quoted phrases and `*` / `?` wildcards. Curly quotes are normalized, hyphenated or punctuation-joined words are searched as phrases (with a notice offering the joined spelling), and punctuation-only inputs other than `*` return zero matches without querying upstream. Narrow by case-insensitive `archive_code`, then `archive_number`, then `inventory_number` (each needs the one before), and by `year_from` / `year_to` on the inventory span
- Up to 100 matching pages per call within a 10,000-result window; `total_is_lower_bound` flags a count at that ceiling, snippets keep the source's emphasis markers, and `facets` summarizes counts at the next narrower scope (`archive`, `collection`, or `inventory`, using full browse counts when `query` is `*` without year filters)

---

### `genealogy_get_transcription` <sub>tool</sub>

- `id` or canonical page link from a `genealogy_search_transcriptions` hit
- The full page `text`, the holding `archive` (code, name, ISIL), `archive_number`, an `inventory` reference when supplied, page number, and `scan_url` when the source supplies one; an unknown ID returns `found: false`

---

### `genealogy_list_reference` <sub>tool</sub>

- One `topic` per call: `sources`, `identifiers`, `privacy_levels`, `dates`, `archives`, `source_types`, `relation_types`, `search_syntax`, or `limits`
- `sources` gives each source's years under the active privacy policy, live `as_of` date, publisher, dataset link, and supported filters, plus `ready` and `loaded_rows` for mirror sources. `archives` and `source_types` come from Open Archives, cached for a day, and fall back to the last good copy with a notice while it is unavailable. `limits` gives each tool's default and maximum page size and each record source's cap
- `filter` keeps one country's `sources` when it is a country code or name, otherwise the `sources` whose ID, kind, publisher, or description, the `archives` whose code or name, or the `source_types` whose value or English label, contains its text, ignoring case and accents. It fails as `unsupported_filter` with any other topic

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Genealogy-specific:

- Live reads from WikiTree, Open Archives, the Swedish National Archives, Public Record Office Victoria, Queensland State Archives, and open-data portals in the United States, Canada, Australia, Belgium, and Catalonia, with no API keys. Nothing WikiTree returns is kept after the request
- Optional mirror of 18 more indexes, built and refreshed by a separate CLI and served from a verified SQLite snapshot (see [Optional local mirror](#optional-local-mirror))
- Historical privacy policy, on by default: WikiTree returns only profiles with evidence of death and pedigrees stop at withheld profiles; indexes that can name living people, such as most marriages and births, prisoners, and wards, return events more than 100 years old and drop unknown years; VA burial rows for family members omit the veteran's name. WikiTree's own privacy levels apply in every mode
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

The 18 mirrored indexes need a local mirror and `GENEALOGY_MIRROR_ENABLED=true` (see [Optional local mirror](#optional-local-mirror)). For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `GENEALOGY_MIRROR_ENABLED` | Search the 18 mirrored indexes. Set `true` once the mirror CLI has built a snapshot. | `false` |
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

The mirror holds 18 indexes: twelve US ones from Reclaim the Records releases on the Internet Archive, three from the Swedish National Archives, two from Museums of History NSW, and the SlaveVoyages African Names database. A build streams the files into SQLite, keeps only the projected fields, verifies the result, and publishes it as one snapshot. The default build reads 63 files, about 3.67 GB, into a snapshot of about 20 GB; plan disk for that, a replacement build during refresh, and SQLite's working files.

When an upgrade adds sources, the published snapshot keeps serving the ones it has. Run `init` again to build only the missing ones.

With the package installed globally, manage it with the mirror CLI:

```sh
npm install -g @cyanheads/genealogy-mcp-server
genealogy-mcp-server-mirror init      # build the first snapshot
genealogy-mcp-server-mirror verify    # check the published snapshot
genealogy-mcp-server-mirror refresh   # pick up changed release files or the next year past the privacy cutoff
```

From a checkout, run `bun run build`, then `bun run mirror:init`, `mirror:verify`, or `mirror:refresh`. The server only reads the published snapshot; set `GENEALOGY_MIRROR_ENABLED=true` in its environment and give the server and the CLI the same `GENEALOGY_MIRROR_PATH`.

A snapshot matches one privacy setting. For private stdio research with `GENEALOGY_WITHHOLD_LIVING=false`, build a separate mirror directory under that same setting (98 files, about 4.85 GB) and point that client at it.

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
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`). Ten read-only tools. |
| `src/services/genealogy` | Discovery, record-source routing, source descriptors, and shared schemas. |
| `src/services/wikitree` | WikiTree search, profile reads, privacy filtering, and pedigree walks. |
| `src/services/open-archives` | Open Archives records, transcriptions, and reference lists. |
| `src/services/socrata` | US, Canadian, Australian, and Catalan indexes on Socrata open-data portals. |
| `src/services/riksarkivet` | Swedish birth and marriage registers. |
| `src/services/prov` | Public Record Office Victoria indexes. |
| `src/services/queensland` | Queensland State Archives indexes. |
| `src/services/odwb` | Belgian indexes on the Opendatasoft portal. |
| `src/services/mirror` | Mirror ingestion, SQLite snapshots, and the mirror CLI. |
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
