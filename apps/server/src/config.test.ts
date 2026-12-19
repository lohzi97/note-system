import { describe, expect, it } from 'vitest';
import { loadCliConfig, loadServerConfig } from './config';

describe('loadServerConfig', () => {
  it('requires NOTES_TOKEN', () => {
    expect(() => loadServerConfig({})).toThrow(/NOTES_TOKEN/);
    expect(() => loadServerConfig({ NOTES_TOKEN: '' })).toThrow(/NOTES_TOKEN/);
  });

  it('applies defaults and resolves paths', () => {
    const config = loadServerConfig({
      NOTES_TOKEN: 'secret',
      NOTES_DATA_DIR: 'relative/data',
      NOTES_STATIC_DIR: '/srv/public',
    });
    expect(config.token).toBe('secret');
    expect(config.dataDir.endsWith('/relative/data')).toBe(true);
    expect(config.staticDir).toBe('/srv/public');
    expect(config.port).toBe(8787);
    expect(config.host).toBe('0.0.0.0');
    expect(config.logLevel).toBe('info');
    expect(config.production).toBe(false);
  });

  it('treats empty optional variables as unset', () => {
    const config = loadServerConfig({
      NOTES_TOKEN: 'secret',
      NOTES_STATIC_DIR: '',
      PORT: '',
      LOG_LEVEL: '',
      HOST: '',
    });
    expect(config.staticDir).toBeUndefined();
    expect(config.port).toBe(8787);
    expect(config.logLevel).toBe('info');
    expect(config.host).toBe('0.0.0.0');
  });

  it('rejects an invalid port or log level', () => {
    expect(() => loadServerConfig({ NOTES_TOKEN: 'secret', PORT: 'nope' })).toThrow(/PORT/);
    expect(() => loadServerConfig({ NOTES_TOKEN: 'secret', LOG_LEVEL: 'loud' })).toThrow(
      /LOG_LEVEL/,
    );
  });

  it('detects production mode', () => {
    expect(loadServerConfig({ NOTES_TOKEN: 's', NODE_ENV: 'production' }).production).toBe(true);
  });
});

describe('loadCliConfig', () => {
  it('does not require a token', () => {
    const config = loadCliConfig({ NOTES_DATA_DIR: '/data' });
    expect(config.dataDir).toBe('/data');
    expect(config.logLevel).toBe('info');
  });
});
