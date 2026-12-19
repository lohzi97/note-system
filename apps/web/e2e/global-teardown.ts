import { rmSync } from 'node:fs';
import type { FullConfig } from '@playwright/test';
import { DATA_DIR_METADATA_KEY } from './constants';

export default async function globalTeardown(config: FullConfig): Promise<void> {
  const value = config.metadata[DATA_DIR_METADATA_KEY];
  if (typeof value !== 'string' || !value.startsWith('/tmp/notes-e2e-')) return;
  rmSync(value, { recursive: true, force: true });
}
