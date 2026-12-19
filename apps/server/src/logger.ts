import pino from 'pino';
import type { LogLevel } from './config';

export type Logger = pino.Logger;

export interface LoggerOptions {
  level: LogLevel;
  pretty: boolean;
}

export function createLogger(options: LoggerOptions): Logger {
  return pino({
    level: options.level,
    redact: {
      paths: ['req.headers.authorization', 'authorization', 'token', '*.token'],
      censor: '[redacted]',
    },
    ...(options.pretty
      ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
      : {}),
  });
}
