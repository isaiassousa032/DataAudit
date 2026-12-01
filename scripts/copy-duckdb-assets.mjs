import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sourceDir = path.join(rootDir, 'node_modules', '@duckdb', 'duckdb-wasm', 'dist');
const targetDir = path.join(rootDir, 'public', 'duckdb');

const REQUIRED_FILES = [
  'duckdb-eh.wasm',
  'duckdb-browser-eh.worker.js',
  'duckdb-mvp.wasm',
  'duckdb-browser-mvp.worker.js',
];

if (!fs.existsSync(sourceDir)) {
  console.warn('[copy-duckdb-assets] @duckdb/duckdb-wasm ainda não instalado; pulando cópia.');
  process.exit(0);
}

fs.mkdirSync(targetDir, { recursive: true });

let copiedCount = 0;
for (const filename of REQUIRED_FILES) {
  const src = path.join(sourceDir, filename);
  const dst = path.join(targetDir, filename);
  if (!fs.existsSync(src)) {
    throw new Error(`[copy-duckdb-assets] Arquivo obrigatório não encontrado em ${src}`);
  }
  const srcStat = fs.statSync(src);
  const dstExists = fs.existsSync(dst);
  const dstStat = dstExists ? fs.statSync(dst) : null;

  if (!dstExists || dstStat.size !== srcStat.size) {
    fs.copyFileSync(src, dst);
    copiedCount += 1;
  }
}

console.log(
  `[copy-duckdb-assets] DuckDB-Wasm local sincronizado (${copiedCount} atualizados, ${REQUIRED_FILES.length} verificados) em public/duckdb/.`
);
