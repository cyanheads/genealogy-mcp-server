#!/usr/bin/env node
/**
 * @fileoverview Local command-line entry point for mirror init, refresh and verification.
 * @module services/mirror/mirror-cli
 */
import { config } from '@cyanheads/mcp-ts-core/config';
import { logger, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { buildMirror, verifyMirror } from './mirror-build.js';

await logger.initialize(config.logLevel, 'stdio');
const command = process.argv[2];
const controller = new AbortController();
const stop = () => controller.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  if (command !== 'init' && command !== 'refresh' && command !== 'verify') {
    throw new Error('Usage: genealogy-mcp-server-mirror <init|refresh|verify>');
  }
  const result =
    command === 'verify'
      ? await verifyMirror(controller.signal)
      : await buildMirror(command, controller.signal);
  const additionalContext = {
    command,
    publishedAt: result.publishedAt,
    withholdLiving: result.withholdLiving,
    cutoff: result.cutoff,
    sources: Object.fromEntries(
      Object.entries(result.sources).map(([id, { total, asOf, overlap, fileCounts }]) => [
        id,
        { total, asOf, overlap, fileCounts },
      ]),
    ),
  };
  logger.info(
    'Mirror generation verified',
    requestContextService.createRequestContext({
      operation: 'mirror-cli',
      additionalContext,
    }),
  );
} catch (err) {
  logger.error(
    'Mirror command failed',
    requestContextService.createRequestContext({
      operation: 'mirror-cli',
      additionalContext: {
        command,
        error: err instanceof Error ? err.message : 'Unexpected mirror error.',
      },
    }),
  );
  process.exitCode = controller.signal.aborted ? 130 : 1;
} finally {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
}
