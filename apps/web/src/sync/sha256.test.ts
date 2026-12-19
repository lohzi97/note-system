import { describe, expect, it } from 'vitest';
import { sha256Hex, sha256HexFallback } from './sha256';

const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const LONG = '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1';

describe('sha256Hex', () => {
  it('matches known SHA-256 test vectors', async () => {
    expect(await sha256Hex('')).toBe(EMPTY);
    expect(await sha256Hex('abc')).toBe(ABC);
    expect(await sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(LONG);
  });

  it('has a pure-JS fallback that matches the WebCrypto digest', async () => {
    expect(sha256HexFallback('')).toBe(EMPTY);
    expect(sha256HexFallback('abc')).toBe(ABC);
    const unicode = '---\ntitle: Ünïcode 日本語\n---\n# Hello\n';
    expect(sha256HexFallback(unicode)).toBe(await sha256Hex(unicode));
  });
});
