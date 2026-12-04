import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const releaseDir = path.join(rootDir, 'release');

if (!fs.existsSync(releaseDir)) {
  console.error('[generate-checksums] Diretório release/ não encontrado.');
  process.exit(1);
}

const artifactExts = new Set(['.exe', '.zip', '.msi', '.dmg', '.AppImage']);
const entries = fs
  .readdirSync(releaseDir)
  .filter((name) => artifactExts.has(path.extname(name)))
  .sort();

if (entries.length === 0) {
  console.warn('[generate-checksums] Nenhum artefato de release (.exe/.zip) encontrado em release/.');
  process.exit(0);
}

const lines = entries.map((fileName) => {
  const fullPath = path.join(releaseDir, fileName);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
  return `${hash}  ${fileName}`;
});

const outPath = path.join(releaseDir, 'SHA256SUMS.txt');
fs.writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
console.log(`[generate-checksums] Gerado ${outPath} com ${lines.length} artefato(s):`);
for (const line of lines) {
  console.log(`  ${line}`);
}
