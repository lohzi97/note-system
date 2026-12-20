import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocket, type RawData } from 'ws';
import { z } from 'zod';
import { DEFAULT_TIMEZONE, isValidTimeZone, migratePropertyLines } from './header';

export const DEFAULT_NOTES_URL = 'https://notes.lohzi.com';

const USAGE = `Usage: notion-import-apply --source <seed-dir> [--dry-run | --apply]

Applies the custom Notion property-line cleanup to notes on a live server. Only notes whose
path exists in the seed directory are migrated.

Environment:
  NOTES_URL    Server base URL (default: https://notes.lohzi.com)
  NOTES_TOKEN  Personal bearer token (required; read from the environment, never from .env)

Options:
  --source <dir>      Seed vault directory to match note paths against
  --dry-run           Print the paths that would change without writing (default)
  --apply             Send put messages for changed notes
  -h, --help          Show this help
`;

const CONNECT_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 15_000;

export class ApplyUsageError extends Error {}

export interface RemoteNote {
  id: string;
  path: string;
  rev: number;
  content: string;
}

export interface BootstrapSnapshot {
  serverRev: number;
  notes: RemoteNote[];
}

export interface PutRequest {
  id: string;
  path: string;
  content: string;
  baseRev: number;
  hash: string;
}

export type PutOutcome =
  | { kind: 'ack'; rev: number; hash: string }
  | { kind: 'conflict'; rev: number; conflictPath?: string }
  | { kind: 'error'; message: string };

export interface LiveSession {
  put(request: PutRequest): Promise<PutOutcome>;
  close(): Promise<void>;
}

export interface LiveTransport {
  bootstrap(): Promise<BootstrapSnapshot>;
  connect(options: { since: number }): Promise<LiveSession>;
}

export interface LiveMigrationIssue {
  path?: string;
  message: string;
}

export interface LiveMigrationReport {
  mode: 'dry-run' | 'apply';
  seedPages: number;
  serverNotes: number;
  matched: number;
  unchanged: number;
  changed: string[];
  applied: string[];
  skippedNotInSeed: number;
  conflicts: LiveMigrationIssue[];
  errors: LiveMigrationIssue[];
  warnings: LiveMigrationIssue[];
  ok: boolean;
}

const BootstrapNoteSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  rev: z.number().int().nonnegative(),
  content: z.string(),
});

const BootstrapSchema = z.object({
  serverRev: z.number().int().nonnegative(),
  notes: z.array(BootstrapNoteSchema),
});

const ServerMessageSchema = z
  .object({
    t: z.string(),
    id: z.string().optional(),
    rev: z.number().optional(),
    hash: z.string().optional(),
    message: z.string().optional(),
    conflict: z.object({ id: z.string(), path: z.string() }).optional(),
  })
  .passthrough();

type ServerMessage = z.infer<typeof ServerMessageSchema>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function rawDataToString(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function websocketUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`NOTES_URL must be an http(s) URL: ${baseUrl}`);
  }
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const basePath = url.pathname.replace(/\/+$/, '');
  url.pathname = `${basePath}/ws`;
  return url.toString();
}

function bootstrapUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`NOTES_URL must be an http(s) URL: ${baseUrl}`);
  }
  const basePath = url.pathname.replace(/\/+$/, '');
  url.pathname = `${basePath}/api/v1/bootstrap`;
  return url.toString();
}

interface Waiter {
  predicate: (message: ServerMessage) => boolean;
  resolve: (message: ServerMessage) => void;
  reject: (error: Error) => void;
}

class MessageChannel {
  private readonly inbox: ServerMessage[] = [];
  private readonly waiters: Waiter[] = [];
  private failure: Error | null = null;

  constructor(socket: WebSocket) {
    socket.on('message', (data, isBinary) => {
      if (isBinary) return;
      this.receive(rawDataToString(data));
    });
    socket.on('error', (error) => {
      this.failAll(error instanceof Error ? error : new Error(String(error)));
    });
    socket.on('close', (code, reason) => {
      const detail = reason.length > 0 ? `: ${reason.toString()}` : '';
      this.failAll(new Error(`websocket closed (${code}${detail})`));
    });
  }

  waitFor(
    predicate: (message: ServerMessage) => boolean,
    timeoutMs: number,
    label: string,
  ): Promise<ServerMessage> {
    const index = this.inbox.findIndex(predicate);
    if (index >= 0) {
      const found = this.inbox.splice(index, 1)[0];
      if (found !== undefined) return Promise.resolve(found);
    }
    if (this.failure !== null) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const timer: { value?: NodeJS.Timeout } = {};
      const waiter: Waiter = {
        predicate,
        resolve: (message) => {
          if (timer.value !== undefined) clearTimeout(timer.value);
          resolve(message);
        },
        reject: (error) => {
          if (timer.value !== undefined) clearTimeout(timer.value);
          reject(error);
        },
      };
      timer.value = setTimeout(() => {
        const position = this.waiters.indexOf(waiter);
        if (position >= 0) this.waiters.splice(position, 1);
        reject(new Error(`timed out waiting for ${label}`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  private receive(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const result = ServerMessageSchema.safeParse(parsed);
    if (!result.success) return;
    const message = result.data;
    for (let index = 0; index < this.waiters.length; index += 1) {
      const waiter = this.waiters[index];
      if (waiter !== undefined && waiter.predicate(message)) {
        this.waiters.splice(index, 1);
        waiter.resolve(message);
        return;
      }
    }
    this.inbox.push(message);
  }

  private failAll(error: Error): void {
    if (this.failure === null) this.failure = error;
    const waiters = this.waiters.splice(0);
    for (const waiter of waiters) waiter.reject(error);
  }
}

function openSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.terminate();
      reject(new Error('timed out connecting to websocket'));
    }, CONNECT_TIMEOUT_MS);
    socket.once('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
}

class WebSocketLiveSession implements LiveSession {
  private readonly socket: WebSocket;
  private readonly channel: MessageChannel;

  constructor(socket: WebSocket, channel: MessageChannel) {
    this.socket = socket;
    this.channel = channel;
  }

  async put(request: PutRequest): Promise<PutOutcome> {
    this.socket.send(
      JSON.stringify({
        t: 'put',
        note: {
          id: request.id,
          path: request.path,
          content: request.content,
          baseRev: request.baseRev,
          hash: request.hash,
        },
      }),
    );
    const response = await this.channel.waitFor(
      (message) =>
        (message.t === 'ack' || message.t === 'conflict' || message.t === 'error') &&
        (message.id === request.id || (message.t === 'error' && message.id === undefined)),
      REQUEST_TIMEOUT_MS,
      `response for ${request.path}`,
    );
    if (response.t === 'ack') {
      return { kind: 'ack', rev: response.rev ?? 0, hash: response.hash ?? '' };
    }
    if (response.t === 'conflict') {
      const conflictPath = response.conflict?.path;
      return conflictPath === undefined
        ? { kind: 'conflict', rev: response.rev ?? 0 }
        : { kind: 'conflict', rev: response.rev ?? 0, conflictPath };
    }
    return { kind: 'error', message: response.message ?? 'server reported an error' };
  }

  async close(): Promise<void> {
    if (this.socket.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.socket.terminate();
        resolve();
      }, 2_000);
      this.socket.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        this.socket.close();
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }
}

export function createLiveTransport(options: { url: string; token: string }): LiveTransport {
  const { url, token } = options;
  if (token.trim() === '') throw new Error('NOTES_TOKEN is required');
  const wsUrl = websocketUrl(url);
  const restUrl = bootstrapUrl(url);

  return {
    async bootstrap(): Promise<BootstrapSnapshot> {
      let response;
      try {
        response = await fetch(restUrl, {
          headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        });
      } catch (error) {
        throw new Error(`bootstrap request failed: ${errorMessage(error)}`);
      }
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const detail = body.trim().length > 0 ? `: ${body.trim().slice(0, 200)}` : '';
        throw new Error(`bootstrap failed with HTTP ${response.status}${detail}`);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error) {
        throw new Error(`bootstrap response is not valid JSON: ${errorMessage(error)}`);
      }
      const parsed = BootstrapSchema.safeParse(payload);
      if (!parsed.success) {
        throw new Error(
          `invalid bootstrap response: ${parsed.error.issues[0]?.message ?? 'schema validation failed'}`,
        );
      }
      return parsed.data;
    },

    async connect(options: { since: number }): Promise<LiveSession> {
      const socket = await openSocket(wsUrl);
      const channel = new MessageChannel(socket);
      try {
        socket.send(JSON.stringify({ t: 'auth', token }));
        const auth = await channel.waitFor(
          (message) =>
            message.t === 'auth_ok' || message.t === 'auth_error' || message.t === 'error',
          REQUEST_TIMEOUT_MS,
          'websocket authentication',
        );
        if (auth.t !== 'auth_ok') {
          throw new Error(`websocket authentication failed: ${auth.message ?? 'unknown error'}`);
        }
        socket.send(JSON.stringify({ t: 'sub', since: options.since }));
        // There is no subscribe acknowledgement; the pong is a barrier proving the server
        // processed the subscription before the first put.
        socket.send(JSON.stringify({ t: 'ping' }));
        await channel.waitFor((message) => message.t === 'pong', REQUEST_TIMEOUT_MS, 'pong');
      } catch (error) {
        socket.terminate();
        throw error;
      }
      return new WebSocketLiveSession(socket, channel);
    },
  };
}

async function collectSeedPaths(sourceDir: string): Promise<Set<string>> {
  const root = path.resolve(sourceDir);
  let stats;
  try {
    stats = await fs.stat(root);
  } catch {
    throw new Error(`source directory not found: ${root}`);
  }
  if (!stats.isDirectory()) throw new Error(`source directory not found: ${root}`);

  const paths = new Set<string>();
  const visit = async (relDir: string): Promise<void> => {
    const absDir = relDir === '' ? root : path.join(root, ...relDir.split('/'));
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isDirectory()) await visit(rel);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) paths.add(rel);
    }
  };
  await visit('');
  return paths;
}

export interface LiveMigrationOptions {
  sourceDir: string;
  mode: 'dry-run' | 'apply';
  timeZone?: string;
  url?: string;
  token?: string;
}

export async function runLiveMigration(
  options: LiveMigrationOptions,
  injectedTransport?: LiveTransport,
): Promise<LiveMigrationReport> {
  const timeZone = options.timeZone ?? DEFAULT_TIMEZONE;
  if (!isValidTimeZone(timeZone)) throw new Error(`invalid timezone: ${timeZone}`);
  const seedPaths = await collectSeedPaths(options.sourceDir);
  const transport =
    injectedTransport ??
    createLiveTransport({
      url: options.url ?? DEFAULT_NOTES_URL,
      token: options.token ?? '',
    });

  const bootstrap = await transport.bootstrap();
  const report: LiveMigrationReport = {
    mode: options.mode,
    seedPages: seedPaths.size,
    serverNotes: bootstrap.notes.length,
    matched: 0,
    unchanged: 0,
    changed: [],
    applied: [],
    skippedNotInSeed: 0,
    conflicts: [],
    errors: [],
    warnings: [],
    ok: false,
  };

  const session = await transport.connect({ since: bootstrap.serverRev });
  try {
    const notes = [...bootstrap.notes].sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );
    for (const note of notes) {
      if (!seedPaths.has(note.path)) {
        report.skippedNotInSeed += 1;
        continue;
      }
      report.matched += 1;
      let migrated;
      try {
        migrated = migratePropertyLines(note.content, { timeZone });
      } catch (error) {
        report.errors.push({ path: note.path, message: errorMessage(error) });
        continue;
      }
      for (const warning of migrated.warnings) {
        report.warnings.push({ path: note.path, message: warning });
      }
      if (!migrated.changed) {
        report.unchanged += 1;
        continue;
      }
      report.changed.push(note.path);
      if (options.mode === 'dry-run') continue;

      const content = migrated.content;
      const request: PutRequest = {
        id: note.id,
        path: note.path,
        content,
        baseRev: note.rev,
        hash: sha256Hex(content),
      };
      let outcome: PutOutcome;
      try {
        outcome = await session.put(request);
      } catch (error) {
        report.errors.push({ path: note.path, message: errorMessage(error) });
        continue;
      }
      if (outcome.kind === 'ack') {
        report.applied.push(note.path);
      } else if (outcome.kind === 'conflict') {
        report.conflicts.push({
          path: note.path,
          message:
            outcome.conflictPath === undefined
              ? 'conflict'
              : `conflict copy created at ${outcome.conflictPath}`,
        });
      } else {
        report.errors.push({ path: note.path, message: outcome.message });
      }
    }
  } finally {
    try {
      await session.close();
    } catch (error) {
      report.errors.push({ message: `failed to close websocket: ${errorMessage(error)}` });
    }
  }

  report.changed.sort();
  report.applied.sort();
  report.ok = report.errors.length === 0 && report.conflicts.length === 0;
  return report;
}

export function formatLiveReport(report: LiveMigrationReport): string {
  const mode = report.mode === 'dry-run' ? 'dry run' : 'apply';
  const lines: string[] = [];
  lines.push(`Live property migration (${mode}) — ${report.ok ? 'OK' : 'FAILED'}`);
  lines.push(`  seed pages: ${report.seedPages}`);
  lines.push(`  server notes: ${report.serverNotes}`);
  lines.push(`  matched in seed: ${report.matched}`);
  lines.push(`  changed: ${report.changed.length}`);
  lines.push(`  unchanged: ${report.unchanged}`);
  lines.push(`  applied: ${report.applied.length}`);
  lines.push(`  skipped (not in seed): ${report.skippedNotInSeed}`);
  lines.push(`  conflicts: ${report.conflicts.length}`);
  lines.push(`  errors: ${report.errors.length}`);
  lines.push(`  warnings: ${report.warnings.length}`);

  if (report.mode === 'dry-run' && report.changed.length > 0) {
    lines.push('  paths that would change:');
    for (const notePath of report.changed) lines.push(`    ${notePath}`);
  }
  if (report.mode === 'apply' && report.applied.length > 0) {
    lines.push('  paths applied:');
    for (const notePath of report.applied) lines.push(`    ${notePath}`);
  }
  if (report.conflicts.length > 0) {
    lines.push('  conflicts:');
    for (const issue of report.conflicts) {
      lines.push(`    ${issue.path === undefined ? '' : `${issue.path}: `}${issue.message}`);
    }
  }
  if (report.errors.length > 0) {
    lines.push('  errors:');
    for (const issue of report.errors) {
      lines.push(`    ${issue.path === undefined ? '' : `${issue.path}: `}${issue.message}`);
    }
  }
  if (report.warnings.length > 0) {
    lines.push('  warnings:');
    for (const issue of report.warnings) {
      lines.push(`    ${issue.path === undefined ? '' : `${issue.path}: `}${issue.message}`);
    }
  }
  return lines.join('\n');
}

export interface ApplyCliOptions {
  sourceDir: string;
  mode: 'dry-run' | 'apply';
  help: boolean;
}

export function parseApplyArgs(argv: string[]): ApplyCliOptions {
  let sourceDir: string | undefined;
  let mode: 'dry-run' | 'apply' | undefined;
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    // pnpm forwards the `--` separator to the script, so accept and ignore it.
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--dry-run') {
      if (mode === 'apply')
        throw new ApplyUsageError('--dry-run and --apply are mutually exclusive');
      mode = 'dry-run';
      continue;
    }
    if (arg === '--apply') {
      if (mode === 'dry-run')
        throw new ApplyUsageError('--dry-run and --apply are mutually exclusive');
      mode = 'apply';
      continue;
    }
    if (arg === '--source' || arg.startsWith('--source=')) {
      const value = arg === '--source' ? argv[index + 1] : arg.slice('--source='.length);
      if (arg === '--source') index += 1;
      if (value === undefined || value.length === 0) {
        throw new ApplyUsageError('--source requires a directory path');
      }
      sourceDir = value;
      continue;
    }
    if (arg.startsWith('-')) throw new ApplyUsageError(`unknown option: ${arg}`);
    throw new ApplyUsageError(`unexpected argument: ${arg}`);
  }

  if (help) {
    return { sourceDir: sourceDir ?? '', mode: mode ?? 'dry-run', help: true };
  }
  if (sourceDir === undefined || sourceDir.length === 0) {
    throw new ApplyUsageError('--source <seed-dir> is required');
  }
  return { sourceDir, mode: mode ?? 'dry-run', help: false };
}

export async function main(
  argv: string[],
  env: NodeJS.ProcessEnv,
  injectedTransport?: LiveTransport,
): Promise<number> {
  let options: ApplyCliOptions;
  try {
    options = parseApplyArgs(argv);
  } catch (error) {
    if (error instanceof ApplyUsageError) {
      process.stderr.write(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    throw error;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  const token = (env.NOTES_TOKEN ?? '').trim();
  if (token === '') {
    process.stderr.write('error: NOTES_TOKEN is required in the environment\n');
    return 2;
  }
  const url = (env.NOTES_URL ?? '').trim() || DEFAULT_NOTES_URL;

  try {
    const report = await runLiveMigration(
      {
        sourceDir: options.sourceDir,
        mode: options.mode,
        timeZone: DEFAULT_TIMEZONE,
        url,
        token,
      },
      injectedTransport,
    );
    process.stdout.write(`${formatLiveReport(report)}\n`);
    return report.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`error: ${errorMessage(error)}\n`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
