import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node24',
  outDir: 'dist',
  clean: true,
  // @notes/protocol is consumed from TypeScript source, which cannot be loaded from node_modules at runtime.
  noExternal: ['@notes/protocol'],
});
