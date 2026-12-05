import fs from 'node:fs/promises';
import path from 'node:path';
import type { DbtProjectFileEntry, DbtProjectScanResult } from '@/core/types/dbtProject';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  'dbt_packages',
  'dbt_modules',
  'logs',
  '__pycache__',
]);

const MAX_FILES = 600;
const MAX_DEPTH = 10;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 15 * 1024 * 1024;

/**
 * Varre recursivamente uma pasta de projeto dbt local (sem depender de Electron ou dbt-core),
 * coletando `dbt_project.yml`, `models/`, `snapshots/`, `tests/`, `seeds/` e `target/manifest.json`.
 * Compartilhado entre o Desktop (Electron Main) e a CLI (`dataaudit dbt`).
 */
export async function scanDbtProjectFolder(dirPath: string): Promise<DbtProjectScanResult> {
  const resolvedRoot = path.resolve(dirPath);
  const files: DbtProjectFileEntry[] = [];
  let truncated = false;

  const walk = async (currentDir: string, relPrefix: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) {
      if (files.length >= MAX_FILES) truncated = true;
      return;
    }

    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        truncated = true;
        return;
      }
      const entryRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const lowerRel = entryRel.toLowerCase();

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        // Dentro de target/, lê apenas target/manifest.json (evita ler compiled/run inteiros)
        if (lowerRel === 'target') {
          const manifestPath = path.join(currentDir, entry.name, 'manifest.json');
          try {
            const stat = await fs.stat(manifestPath);
            if (stat.isFile() && stat.size <= MAX_MANIFEST_BYTES) {
              const content = await fs.readFile(manifestPath, 'utf8');
              files.push({ relativePath: 'target/manifest.json', content });
            }
          } catch {
            // target/manifest.json opcional
          }
          continue;
        }
        await walk(path.join(currentDir, entry.name), entryRel, depth + 1);
        continue;
      }

      if (!entry.isFile()) continue;

      const isRootProjectYml = lowerRel === 'dbt_project.yml' || lowerRel === 'dbt_project.yaml';
      const isDbtAsset =
        (lowerRel.startsWith('models/') ||
          lowerRel.startsWith('snapshots/') ||
          lowerRel.startsWith('tests/') ||
          lowerRel.startsWith('seeds/')) &&
        /\.(sql|ya?ml|csv)$/i.test(lowerRel);

      if (!isRootProjectYml && !isDbtAsset) continue;

      try {
        const fullPath = path.join(currentDir, entry.name);
        const stat = await fs.stat(fullPath);
        if (stat.size > MAX_TEXT_BYTES) continue;
        const content = await fs.readFile(fullPath, 'utf8');
        files.push({ relativePath: entryRel, content });
      } catch {
        // ignora arquivo inacessível
      }
    }
  };

  await walk(resolvedRoot, '', 0);

  return {
    rootPath: resolvedRoot,
    projectName: path.basename(resolvedRoot),
    files,
    truncated,
  };
}
