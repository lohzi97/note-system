/** Shared between playwright.config.ts (webServer env) and the tests. */
export const E2E_TOKEN = 'notes-e2e-token';
export const WEB_URL = 'http://127.0.0.1:5173';
export const SERVER_URL = 'http://127.0.0.1:8787';

/** Metadata key carrying the per-run data directory from the config to setup/teardown/tests. */
export const DATA_DIR_METADATA_KEY = 'notesE2eDataDir';
