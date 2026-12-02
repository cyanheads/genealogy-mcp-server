# genealogy-mcp-server - Directory Structure

Generated on: 2026-12-02 06:02:28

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
│   └── template.md
├── docs/
│   └── design.md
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
│   ├── prune-musl-packages.ts
│   ├── release-github.ts
│   └── tree.ts
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   └── tools/
│   │       └── definitions/
│   │           ├── find-person.tool.ts
│   │           ├── genealogy_find_common_ancestors.tool.ts
│   │           ├── genealogy_get_profiles.tool.ts
│   │           ├── genealogy_get_relatives.tool.ts
│   │           ├── genealogy_search_profiles.tool.ts
│   │           ├── get-record.tool.ts
│   │           ├── get-transcription.tool.ts
│   │           ├── list-reference.tool.ts
│   │           ├── search-records.tool.ts
│   │           └── search-transcriptions.tool.ts
│   ├── services/
│   │   ├── genealogy/
│   │   │   ├── discovery.ts
│   │   │   ├── records.ts
│   │   │   ├── search-records.ts
│   │   │   ├── tool-fields.ts
│   │   │   └── upstream.ts
│   │   ├── mirror/
│   │   │   ├── archive-ingest.ts
│   │   │   ├── mirror-build.ts
│   │   │   ├── mirror-cli.ts
│   │   │   ├── mirror-query-worker.ts
│   │   │   ├── mirror-reader.ts
│   │   │   ├── mirror-service.ts
│   │   │   ├── mirror-snapshot.ts
│   │   │   ├── mirror-sources.ts
│   │   │   ├── mirror-store.ts
│   │   │   ├── project-row.ts
│   │   │   └── snapshot-lock.ts
│   │   ├── open-archives/
│   │   │   ├── client.ts
│   │   │   ├── read-record.ts
│   │   │   ├── record-date.ts
│   │   │   ├── reference.ts
│   │   │   ├── search-records.ts
│   │   │   └── transcriptions.ts
│   │   ├── socrata/
│   │   │   ├── indexes.ts
│   │   │   └── search-index.ts
│   │   └── wikitree/
│   │       ├── find-common-ancestors.ts
│   │       ├── get-profiles.ts
│   │       ├── get-relatives.ts
│   │       ├── profile.ts
│   │       ├── read-family.ts
│   │       ├── read-people.ts
│   │       ├── search-profiles.ts
│   │       ├── tool-output.ts
│   │       ├── walk-pedigree.ts
│   │       └── wiki-request.ts
│   └── index.ts
├── tests/
│   ├── fuzz/
│   ├── integration/
│   ├── mirror/
│   │   ├── archive-fixture.ts
│   │   ├── archive-ingest.test.ts
│   │   ├── mirror.test.ts
│   │   ├── projection.test.ts
│   │   ├── reader.test.ts
│   │   ├── reclaim.test.ts
│   │   └── reviewed-headers.test.ts
│   ├── prompts/
│   ├── records/
│   │   ├── discovery.test.ts
│   │   ├── fixtures.ts
│   │   ├── open-archives.test.ts
│   │   ├── reference.test.ts
│   │   └── socrata.test.ts
│   ├── resources/
│   ├── smoke/
│   ├── tools/
│   └── wikitree/
│       ├── fixtures.ts
│       ├── pedigree.test.ts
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
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
