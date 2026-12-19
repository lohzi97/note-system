export { isDesktopTauri, isTauri } from './is-tauri';
export { invoke } from './invoke';
export type { CommandName, TauriCommands } from './invoke';
export {
  SETTINGS_STORAGE_KEY,
  clearFallbackToken,
  clearToken,
  getToken,
  isKeychainAvailable,
  readFallbackToken,
  readSettingsRecord,
  setToken,
  writeFallbackToken,
  writeSettingsRecord,
} from './token-store';
export type { KeychainStatus, LoadedToken, TokenBackend, TokenStatus } from './token-store';
export {
  applyCloseToTray,
  getAutostartEnabled,
  setAutostartEnabled,
  setTrayStatus,
  syncTrayLabel,
} from './desktop';
export type { AutostartResult, TraySyncState } from './desktop';
export {
  createUpdaterStore,
  isUpdateBannerVisible,
  startUpdateChecker,
  useUpdaterStore,
} from './updater';
export type {
  DownloadEvent,
  UpdateCheckerStore,
  UpdaterBackend,
  UpdaterPhase,
  UpdaterState,
  UpdaterUpdate,
} from './updater';
export { UpdateBanner } from './UpdateBanner';
export { contentHash, dexieMirrorSource, planMirrorWrites, startMirror } from './mirror';
export type {
  MirrorAsset,
  MirrorHandle,
  MirrorNote,
  MirrorPlan,
  MirrorSource,
  MirrorWrite,
  StartMirrorOptions,
} from './mirror';
