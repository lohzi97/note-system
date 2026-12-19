import { join } from 'node:path';
import { VERSION } from './app';
import { loadCliConfig, loadServerConfig } from './config';
import { openDb } from './db';
import { createLogger } from './logger';
import { NotesService } from './notes-service';
import { createServer } from './server';

async function runRebuildIndex(): Promise<void> {
  const config = loadCliConfig();
  const logger = createLogger({ level: config.logLevel, pretty: !config.production });
  const db = openDb(join(config.dataDir, 'db', 'app.db'));
  try {
    const service = new NotesService({ db, dataDir: config.dataDir });
    const summary = service.rebuildIndex();
    logger.info(summary, 'rebuild-index complete');
  } finally {
    db.close();
  }
}

async function runPurge(): Promise<void> {
  const config = loadCliConfig();
  const logger = createLogger({ level: config.logLevel, pretty: !config.production });
  const db = openDb(join(config.dataDir, 'db', 'app.db'));
  try {
    const service = new NotesService({ db, dataDir: config.dataDir });
    const result = service.purge();
    logger.info(result, 'purge complete');
  } finally {
    db.close();
  }
}

async function runServer(): Promise<void> {
  const config = loadServerConfig();
  const logger = createLogger({ level: config.logLevel, pretty: !config.production });
  const server = await createServer({
    dataDir: config.dataDir,
    token: config.token,
    port: config.port,
    hostname: config.host,
    logger,
    ...(config.staticDir === undefined ? {} : { staticDir: config.staticDir }),
  });
  logger.info(
    { port: server.wsPort, host: config.host, dataDir: config.dataDir, version: VERSION },
    'notes server listening',
  );

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    server.close().then(
      () => process.exit(0),
      (error: unknown) => {
        logger.error({ err: error }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === 'rebuild-index') {
    await runRebuildIndex();
    return;
  }
  if (command === 'purge') {
    await runPurge();
    return;
  }
  if (command !== undefined) {
    console.error(`Unknown command "${command}". Usage: notes-server [rebuild-index|purge]`);
    process.exitCode = 1;
    return;
  }
  await runServer();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
