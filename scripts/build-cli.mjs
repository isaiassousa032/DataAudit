import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'dist-cli');
const outFile = path.join(outDir, 'dataaudit.cjs');

fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(rootDir, 'cli', 'index.ts')],
  outfile: outFile,
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'info',
  banner: {
    js: '#!/usr/bin/env node',
  },
  alias: {
    '@': path.join(rootDir, 'src'),
  },
  external: [
    '@duckdb/node-api',
    '@duckdb/node-bindings*',
    '@duckdb/duckdb-wasm',
    'exceljs',
    'exceljs/dist/exceljs.min.js',
  ],
});

try {
  fs.chmodSync(outFile, 0o755);
} catch {
  // chmod opcional no Windows
}

console.log('[build-cli] Bundle CLI gerado em dist-cli/dataaudit.cjs.');
