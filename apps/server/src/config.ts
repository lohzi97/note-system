import { resolve } from 'node:path';
import { z } from 'zod';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const LOG_LEVEL_SCHEMA = z.enum(LOG_LEVELS);

const SHARED_ENV = {
  NOTES_DATA_DIR: z.string().min(1).default('./data'),
  LOG_LEVEL: LOG_LEVEL_SCHEMA.default('info'),
  NODE_ENV: z.string().optional(),
};

const SERVER_ENV_SCHEMA = z.object({
  NOTES_TOKEN: z.string().min(1, 'NOTES_TOKEN is required'),
  NOTES_STATIC_DIR: z.string().min(1).optional(),
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  HOST: z.string().min(1).default('0.0.0.0'),
  ...SHARED_ENV,
});

const CLI_ENV_SCHEMA = z.object(SHARED_ENV);

export interface ServerConfig {
  token: string;
  dataDir: string;
  staticDir?: string;
  port: number;
  host: string;
  logLevel: LogLevel;
  production: boolean;
}

export interface CliConfig {
  dataDir: string;
  logLevel: LogLevel;
  production: boolean;
}

// Empty environment variables are treated as unset so manifests can leave optional values blank.
function cleanEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value !== '') cleaned[key] = value;
  }
  return cleaned;
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || '(env)'}: ${issue.message}`)
    .join('; ');
}

export function loadServerConfig(source: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = SERVER_ENV_SCHEMA.safeParse(cleanEnv(source));
  if (!parsed.success) throw new Error(`invalid environment: ${formatIssues(parsed.error)}`);
  const env = parsed.data;
  const config: ServerConfig = {
    token: env.NOTES_TOKEN,
    dataDir: resolve(env.NOTES_DATA_DIR),
    port: env.PORT,
    host: env.HOST,
    logLevel: env.LOG_LEVEL,
    production: env.NODE_ENV === 'production',
  };
  if (env.NOTES_STATIC_DIR !== undefined) config.staticDir = resolve(env.NOTES_STATIC_DIR);
  return config;
}

export function loadCliConfig(source: NodeJS.ProcessEnv = process.env): CliConfig {
  const parsed = CLI_ENV_SCHEMA.safeParse(cleanEnv(source));
  if (!parsed.success) throw new Error(`invalid environment: ${formatIssues(parsed.error)}`);
  return {
    dataDir: resolve(parsed.data.NOTES_DATA_DIR),
    logLevel: parsed.data.LOG_LEVEL,
    production: parsed.data.NODE_ENV === 'production',
  };
}
