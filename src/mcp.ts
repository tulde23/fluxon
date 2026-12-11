/**
 * `fluxon mcp`: Fluxon's commands as an MCP server, for Claude Code and other agents
 * (2026-11-30), the way Keylo has `keylo mcp`.
 *
 * WHAT IT OFFERS
 *   A tool per CLI command that answers and ends (`Tools` below): code and machines,
 *   devices and what they run, builds, the doctor, GitHub runs. Each takes the command's
 *   own arguments, as `fluxon <command>` does, so the CLI's usage is the tool's. Left out
 *   on purpose: settings and keys (where secrets are kept, never an agent's to move),
 *   `init`, `new` and `open` (they write files or open windows), `install-tool` (installing
 *   software is a person's decision), and `logs` and `record`, which
 *   stream until stopped and so never answer.
 *
 * EACH CALL IS ITS OWN PROCESS
 *   A call runs `fluxon <command> …` as a child, on this same runtime and entry point,
 *   and answers with what it printed. Commands print with console.log; in this process
 *   stdout is the protocol, and one stray line would break the session. A child also
 *   ends cleanly on a timeout or when the agent cancels, and a crash in one command
 *   answers as that call's error, not the server's death.
 *
 * THE PROTOCOL, BY HAND
 *   Only tools, so only `initialize`, `tools/list`, `tools/call`, `ping` and the
 *   cancellation notice: newline-delimited JSON-RPC on stdin and stdout, a few dozen lines
 *   that keep Fluxon free of a dependency it would use one corner of. Logging goes to
 *   stderr, which MCP clients keep for exactly that.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

import type Mcp from '../locales/en-US/mcp.json';
import { loadT } from './shared/nodeText.ts';

const t = loadT<typeof Mcp>('mcp');

/** The protocol versions this server speaks, newest first. */
export const ProtocolVersions = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

interface ToolSpec {
  /** The `fluxon` command it runs. */
  readonly command: string;

  /** Only reads: says nothing changes, so an agent may call it freely. */
  readonly readOnly?: boolean;

  /** Can lose something: clears or uninstalls an app, moves main, uploads to a store. */
  readonly destructive?: boolean;

  /** How long it may run before it is ended. A build takes minutes. */
  readonly timeoutMs?: number;
}

const Minute = 60_000;

/** Every command offered, in the CLI's order. Its description is mcp.json's `tools.<command>`. */
export const Tools: readonly ToolSpec[] = [
  { command: 'code', readOnly: true },
  { command: 'match-mac' },
  { command: 'set-version', destructive: true },
  { command: 'build', destructive: true, timeoutMs: 60 * Minute },
  { command: 'devices', readOnly: true },
  { command: 'boot', timeoutMs: 5 * Minute },
  { command: 'shutdown' },
  { command: 'wipe', destructive: true, timeoutMs: 6 * Minute },
  { command: 'shot' },
  { command: 'builds', readOnly: true },
  { command: 'install', timeoutMs: 10 * Minute },
  { command: 'app', destructive: true },
  { command: 'exits', readOnly: true },
  { command: 'logbuf' },
  { command: 'link' },
  { command: 'geo' },
  { command: 'push' },
  { command: 'capture', timeoutMs: 5 * Minute },
  { command: 'wifi' },
  { command: 'location-users', readOnly: true },
  { command: 'watch-link', readOnly: true },
  { command: 'doctor', readOnly: true, timeoutMs: 5 * Minute },
  { command: 'runs', readOnly: true },
  { command: 'prs', readOnly: true },
  { command: 'project', readOnly: true },
];

const DefaultTimeoutMs = 3 * Minute;

/** What a call answers with, at most: the end of the output, where results and errors are. */
const MaxOutput = 60_000;

/** `fluxon_set_version` for `set-version`: MCP tool names are letters, digits and underscores. */
export const toolName = (command: string): string => `fluxon_${command.replace(/-/g, '_')}`;

export function toolList() {
  return Tools.map((tool) => ({
    name: toolName(tool.command),
    description: t(`tools.${tool.command}` as 'tools.code'),
    inputSchema: {
      type: 'object',
      properties: {
        args: { type: 'array', items: { type: 'string' }, description: t('argsDescription', { command: tool.command }) },
        json: { type: 'boolean', description: t('jsonDescription') },
      },
      additionalProperties: false,
    },
    annotations: {
      title: `fluxon ${tool.command}`,
      readOnlyHint: tool.readOnly === true,
      destructiveHint: tool.destructive === true,
      openWorldHint: true,
    },
  }));
}

/** How to run `fluxon` again from here: this runtime, its flags (type stripping), this entry point. */
export interface Runner {
  readonly exe: string;
  readonly prefix: readonly string[];
}

export const ownRunner = (): Runner => ({ exe: process.execPath, prefix: [...process.execArgv, process.argv[1] ?? ''] });

type Id = string | number;

interface Request {
  readonly jsonrpc?: string;
  readonly id?: Id | null;
  readonly method?: unknown;
  readonly params?: Record<string, unknown>;
}

const tail = (text: string): string => (text.length > MaxOutput ? `${t('truncated', { chars: text.length - MaxOutput })}\n${text.slice(-MaxOutput)}` : text);

/** Runs one tool as a child `fluxon`, resolving with what it printed and whether it failed. */
function runTool(runner: Runner, tool: ToolSpec, args: readonly string[], json: boolean, running: Map<Id, ChildProcess>, id: Id): Promise<{ text: string; failed: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(runner.exe, [...runner.prefix, tool.command, ...args, ...(json ? ['--json'] : [])], {
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let timedOut = false;
    const keep = (chunk: Buffer) => {
      out += chunk.toString('utf8');

      // Bounded while it runs too: a build prints a great deal.
      if (out.length > MaxOutput * 2) {
        out = out.slice(-MaxOutput * 2);
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, tool.timeoutMs ?? DefaultTimeoutMs);

    running.set(id, child);
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.on('error', (error) => {
      clearTimeout(timer);
      running.delete(id);
      resolve({ text: error.message, failed: true });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      running.delete(id);

      const text = tail(out.trimEnd()) || t('noOutput');

      resolve(timedOut ? { text: `${text}\n${t('timedOut', { minutes: Math.round((tool.timeoutMs ?? DefaultTimeoutMs) / Minute) })}`, failed: true } : { text, failed: code !== 0 });
    });
  });
}

/**
 * Answers one message, or nothing for a notification. Exported for the tests, which
 * drive it without a process around it.
 */
export async function answer(message: Request, runner: Runner, running: Map<Id, ChildProcess>, version: string): Promise<object | undefined> {
  const id = message.id;
  const reply = (result: object) => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, text: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message: text } });

  if (typeof message.method !== 'string') {
    return id === undefined ? undefined : fail(-32600, 'Invalid request');
  }

  // Notifications: nothing to answer. A cancelled call's child is ended.
  if (id === undefined || id === null) {
    if (message.method === 'notifications/cancelled') {
      const target = message.params?.['requestId'];

      if ((typeof target === 'string' || typeof target === 'number') && running.has(target)) {
        running.get(target)?.kill();
      }
    }

    return undefined;
  }

  switch (message.method) {
    case 'initialize': {
      const asked = message.params?.['protocolVersion'];
      const protocolVersion = typeof asked === 'string' && (ProtocolVersions as readonly string[]).includes(asked) ? asked : ProtocolVersions[0];

      return reply({ protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'fluxon', version }, instructions: t('instructions') });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: toolList() });
    case 'tools/call': {
      const name = message.params?.['name'];
      const tool = Tools.find((candidate) => toolName(candidate.command) === name);

      if (!tool) {
        return fail(-32602, t('unknownTool', { name: String(name) }));
      }

      const input = (message.params?.['arguments'] ?? {}) as Record<string, unknown>;
      const args = Array.isArray(input['args']) ? input['args'] : [];

      if (!args.every((arg): arg is string => typeof arg === 'string')) {
        return fail(-32602, t('badArgs'));
      }

      const result = await runTool(runner, tool, args, input['json'] === true, running, id);

      return reply({ content: [{ type: 'text', text: result.text }], isError: result.failed });
    }
    default:
      return fail(-32601, t('unknownMethod', { method: message.method }));
  }
}

/** Serves MCP on stdin and stdout until stdin closes. */
export function serveMcp(version: string): Promise<number> {
  const runner = ownRunner();
  const running = new Map<Id, ChildProcess>();
  const send = (reply: object) => process.stdout.write(`${JSON.stringify(reply)}\n`);

  // Anything a module logs while loading goes to stderr, never into the protocol.
  console.log = (...parts: unknown[]) => console.error(...parts);

  return new Promise((resolve) => {
    const lines = createInterface({ input: process.stdin });
    const pending = new Set<Promise<void>>();

    lines.on('line', (line) => {
      if (!line.trim()) {
        return;
      }

      let message: Request;

      try {
        message = JSON.parse(line) as Request;
      } catch {
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });

        return;
      }

      // Calls run side by side: a long build doesn't hold up a quick question.
      const work = answer(message, runner, running, version)
        .then((reply) => {
          if (reply) {
            send(reply);
          }
        })
        .catch((error: unknown) => {
          if (message.id !== undefined && message.id !== null) {
            send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } });
          }
        })
        .finally(() => pending.delete(work));

      pending.add(work);
    });

    lines.on('close', () => {
      for (const child of running.values()) {
        child.kill();
      }

      void Promise.allSettled([...pending]).then(() => resolve(0));
    });
  });
}
