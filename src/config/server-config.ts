/** @fileoverview Process configuration for historical privacy and the local record mirror. */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from '@cyanheads/mcp-ts-core';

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
    mirrorPath: resolve(
      process.env.GENEALOGY_MIRROR_PATH?.trim() ||
        join(homedir(), '.genealogy-mcp-server', 'mirror'),
    ),
  };
}
