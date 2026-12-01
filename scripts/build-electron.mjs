import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'dist-electron');

fs.mkdirSync(outDir, { recursive: true });

const sharedConfig = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'info',
  alias: {
    '@': path.join(rootDir, 'src'),
  },
};

await Promise.all([
  esbuild.build({
    ...sharedConfig,
    entryPoints: [path.join(rootDir, 'electron', 'main.ts')],
    outfile: path.join(outDir, 'main.cjs'),
    external: ['electron', '@duckdb/node-api', '@duckdb/node-bindings*'],
  }),
  esbuild.build({
    ...sharedConfig,
    entryPoints: [path.join(rootDir, 'electron', 'preload.ts')],
    outfile: path.join(outDir, 'preload.cjs'),
    external: ['electron'],
  }),
  esbuild.build({
    ...sharedConfig,
    entryPoints: [path.join(rootDir, 'electron', 'duckdbWorker.ts')],
    outfile: path.join(outDir, 'duckdbWorker.cjs'),
    external: ['electron', '@duckdb/node-api', '@duckdb/node-bindings*', 'exceljs'],
  }),
]);

console.log('[build-electron] Bundles Electron (main, preload, duckdbWorker) gerados em dist-electron/.');
