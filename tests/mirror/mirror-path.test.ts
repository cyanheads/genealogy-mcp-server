/** @fileoverview GENEALOGY_MIRROR_PATH resolution shared by the mirror CLI and the server. */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getServerConfig, mirrorPath } from '../../src/config/server-config.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('mirrorPath', () => {
  it.each([
    [undefined, join(homedir(), '.genealogy-mcp-server', 'mirror')],
    ['  ', join(homedir(), '.genealogy-mcp-server', 'mirror')],
    ['/srv/genealogy/', '/srv/genealogy'],
    ['~', homedir()],
    ['~/genealogy', join(homedir(), 'genealogy')],
  ])('resolves %j to %s', (value, expected) => {
    vi.stubEnv('GENEALOGY_MIRROR_PATH', value);
    expect(mirrorPath()).toBe(expected);
  });

  // An unsubstituted bundle placeholder must fail like any other relative path.
  it.each(['mirror', './mirror', '~genealogy/mirror', `\${user_config.genealogy_mirror_path}`])(
    'rejects the relative path %j instead of resolving it against the working directory',
    (value) => {
      vi.stubEnv('GENEALOGY_MIRROR_PATH', value);
      let thrown: unknown;
      try {
        mirrorPath();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(McpError);
      expect((thrown as McpError).code).toBe(JsonRpcErrorCode.ConfigurationError);
      expect((thrown as McpError).message).toContain(value);
    },
  );

  it('leaves privacy configuration readable while the mirror path is invalid', () => {
    vi.stubEnv('GENEALOGY_MIRROR_PATH', 'mirror');
    vi.stubEnv('MCP_TRANSPORT_TYPE', 'stdio');
    vi.stubEnv('GENEALOGY_WITHHOLD_LIVING', undefined);
    vi.stubEnv('GENEALOGY_MIRROR_ENABLED', undefined);
    expect(getServerConfig()).toEqual({ withholdLiving: true, mirrorEnabled: false });
  });
});
