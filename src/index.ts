#!/usr/bin/env node
/**
 * @fileoverview genealogy-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';

await createApp({
  name: 'genealogy-mcp-server',
  title: 'genealogy-mcp-server',
  description:
    'Search WikiTree family trees, Open Archives records and transcriptions, and US vital, veteran, and burial indexes via MCP. STDIO or Streamable HTTP.',
  websiteUrl: 'https://github.com/cyanheads/genealogy-mcp-server',
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
});
