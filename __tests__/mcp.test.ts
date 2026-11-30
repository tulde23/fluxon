import type { ChildProcess } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { windowEnv } from '../src/engine/appLaunch.ts';
import { answer, ProtocolVersions, type Runner, toolList, toolName, Tools } from '../src/mcp.ts';

/** A stand-in `fluxon`: prints the arguments it was given, or fails when the first is `fail`. */
const echo: Runner = {
  exe: process.execPath,
  prefix: ['-e', 'const a = process.argv.slice(1); console.log(JSON.stringify(a)); process.exit(a.includes("fail") ? 3 : 0)'],
};

const call = (message: object, runner: Runner = echo, running = new Map<string | number, ChildProcess>()) => answer(message, runner, running, '9.9.9') as Promise<Record<string, any>>;

describe('fluxon mcp', () => {
  it('agrees a protocol version, its own newest when asked for one it does not speak', async () => {
    const known = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    const unknown = await call({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });

    expect(known['result'].protocolVersion).toBe('2025-03-26');
    expect(unknown['result'].protocolVersion).toBe(ProtocolVersions[0]);
    expect(known['result'].serverInfo).toEqual({ name: 'fluxon', version: '9.9.9' });
    expect(known['result'].capabilities).toEqual({ tools: { listChanged: false } });
  });

  it('lists a tool per command, named as MCP allows, and never settings or keys', () => {
    const names = toolList().map((tool) => tool.name);

    expect(names).toHaveLength(Tools.length);
    expect(names.every((name) => /^[a-z0-9_]+$/.test(name))).toBe(true);
    expect(names).toContain('fluxon_set_version');
    expect(names).not.toContain('fluxon_settings');
    expect(names).not.toContain('fluxon_keys');
    expect(names).not.toContain('fluxon_logs');
    expect(toolName('location-users')).toBe('fluxon_location_users');
  });

  it("marks what only reads, and what can lose something", () => {
    const byName = Object.fromEntries(toolList().map((tool) => [tool.name, tool.annotations]));

    expect(byName['fluxon_devices']?.readOnlyHint).toBe(true);
    expect(byName['fluxon_app']?.destructiveHint).toBe(true);
    expect(byName['fluxon_build']?.destructiveHint).toBe(true);
  });

  it('runs a call as its own command, with its arguments and --json when asked', async () => {
    const reply = await call({ jsonrpc: '2.0', id: 'a', method: 'tools/call', params: { name: 'fluxon_shot', arguments: { args: ['local:avd:Pixel', 'x.png'], json: true } } });

    expect(reply['id']).toBe('a');
    expect(reply['result'].isError).toBe(false);
    expect(JSON.parse(reply['result'].content[0].text)).toEqual(['shot', 'local:avd:Pixel', 'x.png', '--json']);
  });

  it("answers a failed command as that call's error, not the server's", async () => {
    const reply = await call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'fluxon_app', arguments: { args: ['fail'] } } });

    expect(reply['result'].isError).toBe(true);
  });

  it('refuses a tool it does not offer and arguments that are not strings', async () => {
    const unknown = await call({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'fluxon_settings', arguments: {} } });
    const bad = await call({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'fluxon_code', arguments: { args: [1] } } });

    expect(unknown['error'].code).toBe(-32602);
    expect(bad['error'].code).toBe(-32602);
  });

  it('answers ping, says when a method is unknown, and stays quiet for a notification', async () => {
    expect((await call({ jsonrpc: '2.0', id: 6, method: 'ping' }))['result']).toEqual({});
    expect((await call({ jsonrpc: '2.0', id: 7, method: 'resources/list' }))['error'].code).toBe(-32601);
    expect(await answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, echo, new Map(), '1')).toBeUndefined();
  });

  it('ends a call the agent cancels', async () => {
    const running = new Map<string | number, ChildProcess>();
    const slow: Runner = { exe: process.execPath, prefix: ['-e', 'setTimeout(() => {}, 60000)'] };
    const pending = call({ jsonrpc: '2.0', id: 'slow', method: 'tools/call', params: { name: 'fluxon_doctor', arguments: {} } }, slow, running);

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(running.has('slow')).toBe(true);

    await answer({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'slow' } }, slow, running, '1');

    const reply = await pending;

    expect(reply['result'].isError).toBe(true);
    expect(running.size).toBe(0);
  });
});

describe('starting the window from the command line', () => {
  it('never hands ELECTRON_RUN_AS_NODE to the window, which would start as Node', () => {
    expect(windowEnv({ ELECTRON_RUN_AS_NODE: '1', PATH: 'x' })).toEqual({ PATH: 'x' });
  });
});
