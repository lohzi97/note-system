import { afterEach, describe, expect, it, vi } from 'vitest';
import { wireEngineLifecycle } from './SyncProvider';

function fakeEngine() {
  return {
    handleOnline: vi.fn(),
    handleOffline: vi.fn(),
    flush: vi.fn(async () => undefined),
  };
}

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
}

describe('wireEngineLifecycle', () => {
  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('reconnects and flushes when the app returns to the foreground', () => {
    const engine = fakeEngine();
    const dispose = wireEngineLifecycle(engine);
    try {
      setVisibility('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(engine.handleOnline).toHaveBeenCalledTimes(1);
      expect(engine.flush).toHaveBeenCalledTimes(1);

      setVisibility('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(engine.flush).toHaveBeenCalledTimes(2);
      expect(engine.handleOnline).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });

  it('treats the Android WebView resume path (pageshow and focus) like a foreground return', () => {
    const engine = fakeEngine();
    const dispose = wireEngineLifecycle(engine);
    try {
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('focus'));
      expect(engine.handleOnline).toHaveBeenCalledTimes(2);
      expect(engine.flush).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  it('maps online and offline events to the engine without flushing', () => {
    const engine = fakeEngine();
    const dispose = wireEngineLifecycle(engine);
    try {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('offline'));
      expect(engine.handleOnline).toHaveBeenCalledTimes(1);
      expect(engine.handleOffline).toHaveBeenCalledTimes(1);
      expect(engine.flush).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('flushes before unload and removes every listener on dispose', () => {
    const engine = fakeEngine();
    const dispose = wireEngineLifecycle(engine);
    window.dispatchEvent(new Event('beforeunload'));
    expect(engine.flush).toHaveBeenCalledTimes(1);
    dispose();

    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('pageshow'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('beforeunload'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(engine.handleOnline).not.toHaveBeenCalled();
    expect(engine.handleOffline).not.toHaveBeenCalled();
    expect(engine.flush).toHaveBeenCalledTimes(1);
  });
});
