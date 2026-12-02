/** @fileoverview Process configuration for historical privacy and the local record mirror. */
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from '@cyanheads/mcp-ts-core';
import { configurationError } from '@cyanheads/mcp-ts-core/errors';

/** Only explicit local opt-out permits loading or returning protected records. */
export function getServerConfig() {
  const transport = (process.env.MCP_TRANSPORT_TYPE || 'stdio').toLowerCase();
  const rawEnabled = process.env.GENEALOGY_MIRROR_ENABLED?.trim();
  return {
    withholdLiving: !(
      transport === 'stdio' &&
      process.env.GENEALOGY_WITHHOLD_LIVING?.trim().toLowerCase() === 'false'
    ),
    mirrorEnabled: rawEnabled ? z.stringbool().parse(rawEnabled) : false,
  };
}

/**
 * Mirror directory shared with the mirror CLI. A leading `~` expands to the home directory. Throws a
 * configuration error for any other relative GENEALOGY_MIRROR_PATH, since each process would resolve
 * it against its own working directory and read a different mirror.
 */
export function mirrorPath(): string {
  const configured = process.env.GENEALOGY_MIRROR_PATH?.trim();
  if (!configured) return join(homedir(), '.genealogy-mcp-server', 'mirror');
  const path = configured.replace(/^~(?=\/|$)/, homedir());
  if (!isAbsolute(path)) {
    throw configurationError(
      `GENEALOGY_MIRROR_PATH must be an absolute path; got "${configured}". Set the same absolute path for the mirror CLI and the MCP client.`,
    );
  }
  return resolve(path);
}
