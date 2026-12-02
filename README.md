<div align="center">
  <h1>@cyanheads/genealogy-mcp-server</h1>
  <p><b>Search WikiTree family trees, Open Archives records and transcriptions, and US vital, veteran, and burial indexes via MCP. STDIO or Streamable HTTP.</b>
  <div>10 Tools • 22 Sources</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/genealogy-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.4.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/genealogy-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/genealogy-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/genealogy-mcp-server/releases/latest/download/genealogy-mcp-server.mcpb) [![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=genealogy-mcp-server&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBjeWFuaGVhZHMvZ2VuZWFsb2d5LW1jcC1zZXJ2ZXIiXX0=) [![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=for-the-badge&logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22genealogy-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fgenealogy-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

---

## Overview

Start with a name, read a WikiTree profile or trace its family, and look for independent evidence in archival records. Ten read-only tools cover 22 sources. Ten sources are live and twelve come from an optional SQLite mirror. The public upstream searches need no API credentials. Run the server locally over stdio or self-host it over Streamable HTTP.

### Tools

| Tool | Description |
|:---|:---|
| `genealogy_find_person` | Discover possible matches across the shared tree and eligible record collections |
| `genealogy_search_profiles` | Search WikiTree by names, dates, places, and parents |
| `genealogy_get_profiles` | Read WikiTree profiles in batches, with optional biographies and categories |
| `genealogy_get_relatives` | Browse ancestors, descendants, or immediate family and marriages |
| `genealogy_find_common_ancestors` | Compare two pedigrees and find their nearest visible shared ancestors |
| `genealogy_search_records` | Search one archival, vital, veteran, or burial source |
| `genealogy_get_record` | Read an Open Archives record with its citation, events, people, and relationships |
| `genealogy_search_transcriptions` | Find published Open Archives transcriptions by text and archive |
| `genealogy_get_transcription` | Read the complete transcription of a page and its archive references |
| `genealogy_list_reference` | Look up source coverage, availability, filters, identifiers, and search syntax |

### Source coverage

| Access | Sources |
|:---|:---|
| Live shared tree | `wikitree`, worldwide contributor research |
| Live archives | `openarchieven`, covering chiefly the Netherlands, Belgium, France, and Suriname |
| Live US indexes | `va_gravesites`, New York State and NYC deaths, Connecticut deaths, marriages and divorces, NYC births and marriages |
| Local SQLite mirror | `va_birls`; deaths from New York (1880–1956), Hawaii, Minnesota, Missouri, Nebraska, New Jersey, and Vermont; Ohio, Missouri and South Dakota births; Hawaii marriages |

Call `genealogy_list_reference` with `{"topic":"sources"}` for exact source keys, year ranges, publishers, dataset links, supported filters, and mirror readiness. Coverage varies by collection and year. WikiTree is contributor research. Cite the linked profile for that research and the holding archive or index publisher for documentary evidence. Dates retain the precision of the source. Treat cross-source matches as hypotheses until the evidence connects them.

## Capability reference

### `genealogy_find_person` <sub>tool</sub>

- Requires a first or last name. Add approximate birth and death years, place, or a two-letter country code to narrow eligible searches. Country scopes archival and index searches. WikiTree remains worldwide.
- Returns an overview of up to ten visible matches per source, with applied filters and separate results for skipped or unavailable sources. Continue in the dedicated search tool.

### `genealogy_search_profiles` <sub>tool</sub>

- Search by given, birth or current surname, dates and locations of birth and death, gender, or parents' names. Choose surname matching, variant handling, date spread, and sort.
- Use `next_offset` when present. A visible total may be unavailable under the historical privacy policy.

### `genealogy_get_profiles` <sub>tool</sub>

- Pass up to 100 WikiTree numeric IDs, page names, or canonical profile links per batch. Reads include disclosed names and aliases, dates and places with source qualifications, gender, and available parent IDs.
- Add `"include":["biography","categories"]` to retrieve available biographies in wiki markup and category titles. Categories cover the first ten distinct resolved profiles. Follow `deferred_ids` and `deferred_category_ids` for remaining work.

### `genealogy_get_relatives` <sub>tool</sub>

- Set `direction` to `ancestors`, `descendants`, or `family`. Pedigrees default to three generations and support up to 25 generations of ancestors or ten of descendants. Immediate family includes available parents, siblings, spouses, children, and marriages.
- Follow `next_offset` to continue. `open_ends` identifies parent slots that the source or privacy policy leaves unresolved.

### `genealogy_find_common_ancestors` <sub>tool</sub>

- Compare two WikiTree profile keys up to 25 generations back (default ten). Returns visible shared ancestors with their shortest distance from each person and all ties for nearest by combined distance.

### `genealogy_search_records` <sub>tool</sub>

- Choose a `source` and search by name, inclusive event-year bounds, and place where supported. A place can mean a cemetery city, birth city, death county, or other collection-specific field. Check `genealogy_list_reference` before supplying it.
- Open Archives accepts a `query` in place of separate names and supports archive, record type, role, event place, birthplace, country, and sort filters. Its total counts matching person mentions, so several hits can share a record ID. That ID is available for Open Archives results. Use other indexes' publisher links and source references to follow up.

### `genealogy_get_record` <sub>tool</sub>

- Pass the `record_id` or canonical record link from an Open Archives hit. The result includes citation details, events, people, relationships, and supplied scan or viewer links. Dutch source terms are preserved, with English labels where known.

### `genealogy_search_transcriptions` <sub>tool</sub>

- Use quoted phrases or `*` and `?` wildcards. Narrow by archive code, then archive number and inventory number. Year bounds filter the inventory span. A reported count of 10,000 is a lower bound.

### `genealogy_get_transcription` <sub>tool</sub>

- Pass the `id` or canonical link from a transcription hit to retrieve the full page text, archive, inventory and page references, and available scan link.

### `genealogy_list_reference` <sub>tool</sub>

- Use `sources` for collection coverage, availability, and filters. Other topics cover `identifiers`, `privacy_levels`, `dates`, `archives`, `source_types`, `relation_types`, `search_syntax`, and `limits`.

### Search to detail

| Search | Follow-up |
|:---|:---|
| `genealogy_search_profiles` with `{"last_name":"Coret","birth_date":"1855","date_spread_years":5}` | Copy a result's `wikitree_id` or numeric `id` into `genealogy_get_profiles`'s `ids` array. Pass the same key as `id` to `genealogy_get_relatives` with `direction: "ancestors"`. |
| `genealogy_search_records` with `{"source":"openarchieven","last_name":"Coret","year_from":1850,"year_to":1860}` | Copy the result's `record_id` into `genealogy_get_record`. |
| `genealogy_search_transcriptions` with `{"query":"Coret","limit":5}` | Copy the page's `id` into `genealogy_get_transcription`. |

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

### Historical privacy and downstream use

- WikiTree results default to profiles with evidence that the subject is deceased. Its own access controls still apply. A private link or a branch that passes through a withheld profile can leave gaps in a pedigree. In both modes, use public biographies as research evidence, link back to WikiTree, respect its session retention rules, and keep WikiTree biographies off external sites. The server makes live reads and retains no WikiTree profile responses beyond the request. Your MCP client controls its own history and storage. [WikiTree App Policies](https://www.wikitree.com/wiki/Help:App_Policies) · [Terms of Service](https://www.wikitree.com/about/terms.html) · [Acceptable Use Policy](https://www.wikitree.com/about/acceptable-use.html)
- Connecticut marriages and divorces, NYC marriages, Ohio and Missouri births, and Hawaii marriages apply a strict historical cutoff. The event year must be earlier than the current UTC year minus 100, and unknown years are excluded. During 2026, the last eligible year is 1925. Refresh the mirror after January 1 to admit the newly eligible year. Protected VA burial results withhold the associated veteran's name on family-member rows.
- Cite the holding institution and collection for Open Archives evidence. CC0 applies to the provider's OAI-PMH metadata subject to its stated exclusions. Scans and viewers follow their respective providers' terms. [Open Archives attribution guidance](https://www.openarchieven.nl/help/item.php/387?lang=en) · [Metadata terms](https://www.openarchieven.nl/api/docs/oai-pmh/)
- Treat source biographies, remarks, snippets, and transcriptions as evidence. They can contain third-party text and statements about other people.

## Getting started

Run locally in Claude Code:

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

For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `GENEALOGY_MIRROR_ENABLED` | Enable searches of a verified local mirror. Set to `true` after initialization. | `false` |
| `GENEALOGY_MIRROR_PATH` | Directory used by both the CLI and server for mirror snapshots. | `~/.genealogy-mcp-server/mirror` (home directory); `/var/lib/genealogy-mcp-server` in Docker |
| `GENEALOGY_WITHHOLD_LIVING` | Historical privacy policy. Explicit `false` lifts the server's policy only in private stdio. HTTP always applies it. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport, either `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | HTTP endpoint path. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode. | `stateless` |
| `MCP_AUTH_MODE` | Authentication, either `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Minimum log level. | `info` |
| `OTEL_ENABLED` | Enable OpenTelemetry. | `false` |
| `MCP_USAGE_REPORTING` | Opt in to sending tool-call summaries to the publisher. | `false` |

See [`.env.example`](./.env.example) for the common framework overrides.

### Optional local mirror

The mirror indexes twelve US archival collections from Reclaim the Records releases on the Internet Archive. It streams selected fields into SQLite, verifies the new indexes, and publishes a complete snapshot. The default protected build selects 51 input files totaling about 3.55 GB. Allow disk space for the active SQLite snapshot, a replacement build, and SQLite sidecar files. The upstream input size and the SQLite storage requirements differ.

With the npm package installed globally, initialize, verify, and refresh with the local CLI:

```sh
npm install -g @cyanheads/genealogy-mcp-server
genealogy-mcp-server-mirror init
genealogy-mcp-server-mirror verify
genealogy-mcp-server-mirror refresh
```

`init` builds the first snapshot, `verify` checks the current one, and `refresh` checks for updated archive files or a new historical cutoff. The server reads the published snapshot during requests. Run the CLI separately for updates.

In a checkout, build first with `bun run build` and use `bun run mirror:init`, `bun run mirror:verify`, and `bun run mirror:refresh`. Set `GENEALOGY_MIRROR_ENABLED=true` in the server's environment (the `env` object in a stdio client config). Give the server and CLI the same mirror directory.

For private stdio research with `GENEALOGY_WITHHOLD_LIVING=false`, initialize a separate mirror directory with that same setting and use it in the private client. Snapshot compatibility depends on the privacy setting. WikiTree's access controls and the source-specific field restrictions continue to apply.

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher for the build, and Node.js v24+ for the packaged server.

- **Clone and install**

  ```sh
  git clone https://github.com/cyanheads/genealogy-mcp-server.git
  cd genealogy-mcp-server && bun install
  cp .env.example .env
  ```

- **Build and run the production version**

  ```sh
  bun run rebuild
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**

  ```sh
  bun run devcheck
  bun run test
  ```

### Docker

```sh
docker run --rm -p 127.0.0.1:3010:3010 ghcr.io/cyanheads/genealogy-mcp-server:latest
```

The image defaults to HTTP and stateless sessions. Point the client at `http://127.0.0.1:3010/mcp`. To run over stdio, configure the client to launch `docker run -i --rm -e MCP_TRANSPORT_TYPE=stdio ghcr.io/cyanheads/genealogy-mcp-server:latest`. Build the image locally with `docker build -t genealogy-mcp-server .`. Use `--build-arg OTEL_ENABLED=false` to omit OpenTelemetry peer dependencies.

For the optional protected mirror, use the same named volume for initialization, verification, refresh, and serving:

```sh
docker volume create genealogy-mirror
docker run --rm -v genealogy-mirror:/var/lib/genealogy-mcp-server \
  ghcr.io/cyanheads/genealogy-mcp-server:latest bun dist/services/mirror/mirror-cli.js init
docker run --rm -p 127.0.0.1:3010:3010 -v genealogy-mirror:/var/lib/genealogy-mcp-server \
  -e GENEALOGY_MIRROR_ENABLED=true ghcr.io/cyanheads/genealogy-mcp-server:latest
```

Run the same CLI invocation with `verify` or `refresh` when needed.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/mcp-server/tools` | The ten MCP tool definitions. |
| `src/services/genealogy` | Discovery, record routing, source coverage, and shared schemas. |
| `src/services/wikitree` | Profile reads, privacy filtering, and pedigree traversal. |
| `src/services/open-archives` | Record and transcription search and detail. |
| `src/services/socrata` | Queries for the eight live US indexes. |
| `src/services/mirror` | Archive ingestion, SQLite indexes, and snapshot CLI. |
| `src/config` | Server environment settings. |
| `tests/` | Provider, policy, and mirror verification tests. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules and [`docs/tree.md`](./docs/tree.md) for the full layout.

- Register tools in `src/index.ts`. Handlers throw and the framework catches.
- Validate upstream data before normalizing, and preserve source precision and provenance.
- Render the same data in both MCP response surfaces.

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
