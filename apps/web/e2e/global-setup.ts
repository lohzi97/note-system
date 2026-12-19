import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FullConfig } from '@playwright/test';
import { DATA_DIR_METADATA_KEY } from './constants';
import { fixtureVaultFiles } from './fixture-vault';

const e2eDir = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(e2eDir, '..');
const repoRoot = resolve(webRoot, '..', '..');
const serverEntry = join(repoRoot, 'apps', 'server', 'dist', 'index.js');
const webManifest = join(webRoot, 'dist', 'manifest.webmanifest');

function dataDirOf(config: FullConfig): string {
  const value = config.metadata[DATA_DIR_METADATA_KEY];
  if (typeof value !== 'string' || !value.startsWith('/tmp/notes-e2e-')) {
    throw new Error(`Unexpected e2e data dir in config metadata: ${String(value)}`);
  }
  return value;
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  const dataDir = dataDirOf(config);
  if (!existsSync(serverEntry)) {
    throw new Error(
      `Server bundle not found at ${serverEntry}. Build it first: ./scripts/pnpm.sh --filter @notes/server build`,
    );
  }

  // The server process was already started by Playwright's webServer plugin with this dataDir;
  // write the synthetic vault now and let rebuild-index register it in the (WAL) SQLite index.
  const vaultDir = join(dataDir, 'vault');
  mkdirSync(vaultDir, { recursive: true });
  for (const file of fixtureVaultFiles()) {
    const target = join(vaultDir, ...file.path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.data);
  }

  try {
    execFileSync(process.execPath, [serverEntry, 'rebuild-index'], {
      env: { ...process.env, NOTES_DATA_DIR: dataDir, LOG_LEVEL: 'warn' },
      encoding: 'utf8',
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`rebuild-index failed for ${dataDir}: ${detail}`);
  }

  // vite-plugin-pwa only emits the manifest in a production build (devOptions stays off, so the
  // dev server has no service worker). Build once when the artifact is missing so the manifest
  // test has something to check on a clean checkout.
  if (!existsSync(webManifest)) {
    const { build } = await import('vite');
    await build({ root: webRoot, logLevel: 'warn' });
  }
}
