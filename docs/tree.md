# genealogy-mcp-server - Directory Structure

Generated on: 2027-01-02 05:28:19

```text
genealogy-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   ├── 0.5.x/
│   ├── 0.6.x/
│   ├── 0.7.x/
│   └── template.md
├── docs/
│   ├── design.md
│   └── sources.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build-sources.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── genealogy-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       └── definitions/
│   │           ├── find-common-ancestors.tool.ts
│   │           ├── find-person.tool.ts
│   │           ├── get-profiles.tool.ts
│   │           ├── get-record.tool.ts
│   │           ├── get-relatives.tool.ts
│   │           ├── get-transcription.tool.ts
│   │           ├── list-reference.tool.ts
│   │           ├── match-profiles.tool.ts
│   │           ├── match-records.tool.ts
│   │           ├── search-profiles.tool.ts
│   │           ├── search-records.tool.ts
│   │           └── search-transcriptions.tool.ts
│   ├── services/
│   │   ├── genealogy/
│   │   │   ├── dataset-date.ts
│   │   │   ├── discovery.ts
│   │   │   ├── match-compare.ts
│   │   │   ├── match-name.ts
│   │   │   ├── match-profiles.ts
│   │   │   ├── match-records.ts
│   │   │   ├── name-folding.ts
│   │   │   ├── record-page.ts
│   │   │   ├── record-providers.ts
│   │   │   ├── records.ts
│   │   │   ├── search-records.ts
│   │   │   ├── select-record-sources.ts
│   │   │   ├── source-date.ts
│   │   │   ├── tool-fields.ts
│   │   │   └── upstream.ts
│   │   ├── matchid/
│   │   │   └── matchid-provider.ts
│   │   ├── mirror/
│   │   │   ├── archives/
│   │   │   │   ├── aliases.ts
│   │   │   │   ├── galway.ts
│   │   │   │   ├── leonore.ts
│   │   │   │   ├── manifest.ts
│   │   │   │   ├── panopticon.ts
│   │   │   │   ├── registration.ts
│   │   │   │   ├── sbl.ts
│   │   │   │   └── wabi.ts
│   │   │   ├── cape-colony/
│   │   │   │   ├── fields.ts
│   │   │   │   ├── readers.ts
│   │   │   │   └── sources.ts
│   │   │   ├── enslaved/
│   │   │   │   ├── index-builder.ts
│   │   │   │   ├── project-person.ts
│   │   │   │   ├── source.ts
│   │   │   │   └── wikibase-stream.ts
│   │   │   ├── finland/
│   │   │   │   ├── read-finnish.ts
│   │   │   │   ├── records.ts
│   │   │   │   └── sources.ts
│   │   │   ├── germany/
│   │   │   │   └── ww1-casualties.ts
│   │   │   ├── nara/
│   │   │   │   ├── army-codes.ts
│   │   │   │   ├── army.ts
│   │   │   │   ├── arrivals.ts
│   │   │   │   ├── code-tables.ts
│   │   │   │   ├── fixed-records.ts
│   │   │   │   ├── irish.ts
│   │   │   │   ├── pow.ts
│   │   │   │   ├── war-cards.ts
│   │   │   │   └── wra.ts
│   │   │   ├── new-south-wales/
│   │   │   │   ├── convicts.ts
│   │   │   │   ├── estates.ts
│   │   │   │   └── fields.ts
│   │   │   ├── new-york/
│   │   │   │   └── deaths.ts
│   │   │   ├── romania/
│   │   │   │   ├── manifest.ts
│   │   │   │   └── war-dead.ts
│   │   │   ├── spain/
│   │   │   │   └── basque-civil-war.ts
│   │   │   ├── sweden/
│   │   │   │   ├── deaths.ts
│   │   │   │   ├── fields.ts
│   │   │   │   ├── medelstad.ts
│   │   │   │   ├── ostersund-hospital.ts
│   │   │   │   ├── ostersund-prison.ts
│   │   │   │   ├── seafarers.ts
│   │   │   │   ├── soldiers.ts
│   │   │   │   └── vastra-harad.ts
│   │   │   ├── us-census-1940/
│   │   │   │   ├── census-codec.ts
│   │   │   │   ├── census-store.ts
│   │   │   │   ├── census-worker.ts
│   │   │   │   └── source.ts
│   │   │   ├── us-ssdi/
│   │   │   │   ├── parse-line.ts
│   │   │   │   ├── source.ts
│   │   │   │   ├── ssa-areas.ts
│   │   │   │   ├── ssdi-codec.ts
│   │   │   │   ├── ssdi-store.ts
│   │   │   │   └── ssdi-worker.ts
│   │   │   ├── african-names.ts
│   │   │   ├── csv-rows.ts
│   │   │   ├── download.ts
│   │   │   ├── internet-archive.ts
│   │   │   ├── json-rows.ts
│   │   │   ├── minnesota.ts
│   │   │   ├── mirror-build.ts
│   │   │   ├── mirror-cli.ts
│   │   │   ├── mirror-provider.ts
│   │   │   ├── mirror-query-worker.ts
│   │   │   ├── mirror-reader.ts
│   │   │   ├── mirror-service.ts
│   │   │   ├── mirror-snapshot.ts
│   │   │   ├── mirror-sources.ts
│   │   │   ├── mirror-store.ts
│   │   │   ├── mirror-sync.ts
│   │   │   ├── name-tokens.ts
│   │   │   ├── project-row.ts
│   │   │   ├── publisher-files.ts
│   │   │   ├── register-sources.ts
│   │   │   ├── row-reader.ts
│   │   │   ├── snapshot-lock.ts
│   │   │   ├── sound-key.ts
│   │   │   ├── xls-rows.ts
│   │   │   └── zip-member.ts
│   │   ├── odwb/
│   │   │   ├── french-date.ts
│   │   │   ├── odwb-provider.ts
│   │   │   ├── search-table.ts
│   │   │   └── tables.ts
│   │   ├── open-archives/
│   │   │   ├── archive-event-group.ts
│   │   │   ├── archive-link-key.ts
│   │   │   ├── archive-record-page.ts
│   │   │   ├── birth-year-records.ts
│   │   │   ├── client.ts
│   │   │   ├── display-text.ts
│   │   │   ├── open-archives-provider.ts
│   │   │   ├── read-record.ts
│   │   │   ├── record-date.ts
│   │   │   ├── reference.ts
│   │   │   ├── search-records.ts
│   │   │   ├── source-labels.ts
│   │   │   └── transcriptions.ts
│   │   ├── prov/
│   │   │   ├── prov-provider.ts
│   │   │   ├── search-series.ts
│   │   │   ├── series.ts
│   │   │   └── trial-brief.ts
│   │   ├── queensland/
│   │   │   ├── queensland-provider.ts
│   │   │   ├── search-tables.ts
│   │   │   └── tables.ts
│   │   ├── riksarkivet/
│   │   │   ├── client.ts
│   │   │   ├── name-terms.ts
│   │   │   ├── read-register-entry.ts
│   │   │   ├── registers.ts
│   │   │   ├── riksarkivet-provider.ts
│   │   │   └── search-registers.ts
│   │   ├── socrata/
│   │   │   ├── acadian-parish.ts
│   │   │   ├── burial-indexes.ts
│   │   │   ├── catalonia-indexes.ts
│   │   │   ├── county-indexes.ts
│   │   │   ├── index-definition.ts
│   │   │   ├── indexes.ts
│   │   │   ├── nova-scotia-indexes.ts
│   │   │   ├── nyc-marriages.ts
│   │   │   ├── search-index.ts
│   │   │   ├── socrata-provider.ts
│   │   │   ├── socrata-row.ts
│   │   │   ├── soql.ts
│   │   │   └── us-state-codes.ts
│   │   └── wikitree/
│   │       ├── find-common-ancestors.ts
│   │       ├── get-profiles.ts
│   │       ├── get-relatives.ts
│   │       ├── profile.ts
│   │       ├── read-family.ts
│   │       ├── read-people.ts
│   │       ├── read-photos.ts
│   │       ├── search-profiles.ts
│   │       ├── walk-pedigree.ts
│   │       └── wiki-request.ts
│   └── index.ts
├── tests/
│   ├── mirror/
│   │   ├── archival-fixtures.ts
│   │   ├── archive-csv.test.ts
│   │   ├── archive-fixture.ts
│   │   ├── archives.test.ts
│   │   ├── basque.test.ts
│   │   ├── cape-colony.test.ts
│   │   ├── census-fixture.ts
│   │   ├── enslaved.test.ts
│   │   ├── germany-ww1.test.ts
│   │   ├── internet-archive.test.ts
│   │   ├── json-rows.test.ts
│   │   ├── minnesota-headers.ts
│   │   ├── mirror-path.test.ts
│   │   ├── mirror-sync.test.ts
│   │   ├── mirror.test.ts
│   │   ├── named-indexes.test.ts
│   │   ├── nara-arrivals.test.ts
│   │   ├── nara-fixed.test.ts
│   │   ├── projection.test.ts
│   │   ├── publisher-files.test.ts
│   │   ├── reader.test.ts
│   │   ├── reclaim.test.ts
│   │   ├── reviewed-headers.test.ts
│   │   ├── romania.test.ts
│   │   ├── row-fixture.ts
│   │   ├── stream-helpers.ts
│   │   ├── sweden-courts.test.ts
│   │   ├── sweden.test.ts
│   │   ├── us-census-1940.test.ts
│   │   ├── us-ssdi.test.ts
│   │   ├── war-and-death-indices.test.ts
│   │   ├── war-fixtures.ts
│   │   ├── war-search.test.ts
│   │   ├── xls-rows.test.ts
│   │   └── zip-member.test.ts
│   ├── records/
│   │   ├── connecticut-surnames.test.ts
│   │   ├── discovery.test.ts
│   │   ├── fixtures.ts
│   │   ├── live-indexes.test.ts
│   │   ├── match-compare.test.ts
│   │   ├── match-records.test.ts
│   │   ├── matchid.test.ts
│   │   ├── matching-archives.test.ts
│   │   ├── matching-names.test.ts
│   │   ├── matching-queries.test.ts
│   │   ├── matching-vitals.test.ts
│   │   ├── nyc-age-pages.test.ts
│   │   ├── odwb.test.ts
│   │   ├── open-archives.test.ts
│   │   ├── prov.test.ts
│   │   ├── queensland.test.ts
│   │   ├── record-detail-page.test.ts
│   │   ├── record-identifiers.test.ts
│   │   ├── record-sources.test.ts
│   │   ├── reference.test.ts
│   │   ├── riksarkivet.test.ts
│   │   ├── search-scope.test.ts
│   │   ├── socrata-sources.test.ts
│   │   ├── socrata.test.ts
│   │   ├── source-date.test.ts
│   │   └── source-docs.test.ts
│   └── wikitree/
│       ├── fixtures.ts
│       ├── match-profiles.test.ts
│       ├── pedigree.test.ts
│       ├── photos.test.ts
│       └── profiles.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
