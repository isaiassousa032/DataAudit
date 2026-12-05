import yaml from 'js-yaml';
import type {
  DbtColumnDoc,
  DbtMaterialization,
  DbtNodeLayer,
  DbtProjectEdge,
  DbtProjectFileEntry,
  DbtProjectGraph,
  DbtProjectNode,
  DbtSourceReference,
} from '@/core/types';

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
}

/**
 * Remove o prefixo de pasta raiz comum quando o projeto vem do `<input webkitdirectory>`
 * (ex.: `meu_dbt/dbt_project.yml` → `dbt_project.yml`).
 */
function stripCommonProjectPrefix(files: DbtProjectFileEntry[]): DbtProjectFileEntry[] {
  const normalized = files.map((f) => ({
    relativePath: normalizePath(f.relativePath),
    content: f.content,
  }));

  const projFile = normalized.find((f) => /(^|\/)dbt_project\.ya?ml$/i.test(f.relativePath));
  if (!projFile) return normalized;

  const idx = projFile.relativePath.lastIndexOf('/');
  if (idx === -1) return normalized;

  const prefix = projFile.relativePath.slice(0, idx + 1);
  return normalized
    .filter((f) => f.relativePath.startsWith(prefix))
    .map((f) => ({
      relativePath: f.relativePath.slice(prefix.length),
      content: f.content,
    }));
}

function baseNameWithoutExt(relPath: string): string {
  const file = relPath.split('/').pop() ?? relPath;
  return file.replace(/\.[^.]+$/, '');
}

function classifyModelLayer(name: string, relPath?: string): DbtNodeLayer {
  const lowerName = name.toLowerCase();
  const lowerPath = (relPath ?? '').toLowerCase();

  if (lowerPath.startsWith('snapshots/') || /^snap_/.test(lowerName)) return 'snapshot';
  if (lowerPath.startsWith('seeds/')) return 'seed';
  if (/(^|\/)staging\//.test(lowerPath) || /^stg_/.test(lowerName)) return 'staging';
  if (/(^|\/)intermediate\//.test(lowerPath) || /^int_/.test(lowerName)) return 'intermediate';
  if (
    /(^|\/)marts?\//.test(lowerPath) ||
    /(^|\/)gold\//.test(lowerPath) ||
    /^(fct_|fact_|dim_|mart_|rpt_|agg_)/.test(lowerName)
  ) {
    return 'mart';
  }
  return 'other';
}

function normalizeTestEntry(raw: unknown): string | null {
  if (typeof raw === 'string') return raw.trim().toLowerCase();
  if (raw && typeof raw === 'object') {
    const keys = Object.keys(raw as Record<string, unknown>);
    if (keys.length > 0) return keys[0].trim().toLowerCase();
  }
  return null;
}

function extractTestsFromYamlObj(obj: Record<string, unknown>): string[] {
  const rawList = Array.isArray(obj.data_tests)
    ? obj.data_tests
    : Array.isArray(obj.tests)
      ? obj.tests
      : [];
  const out: string[] = [];
  for (const item of rawList) {
    const name = normalizeTestEntry(item);
    if (name) out.push(name);
  }
  return out;
}

function stripSqlAndJinjaComments(sql: string): string {
  return sql
    .replace(/\{#[\s\S]*?#\}/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
}

function parseDbtConfigFromSql(cleanSql: string): {
  materialized?: DbtMaterialization;
  uniqueKey?: string;
  tags: string[];
} {
  const result: {
    materialized?: DbtMaterialization;
    uniqueKey?: string;
    tags: string[];
  } = { tags: [] };

  const configRe = /\{\{\s*config\s*\(([\s\S]*?)\)\s*\}\}/gi;
  let m: RegExpExecArray | null;
  while ((m = configRe.exec(cleanSql)) !== null) {
    const body = m[1];
    const matMatch = body.match(/materialized\s*=\s*['"]([a-zA-Z0-9_]+)['"]/i);
    if (matMatch) {
      const val = matMatch[1].toLowerCase();
      if (val === 'view' || val === 'table' || val === 'incremental' || val === 'ephemeral') {
        result.materialized = val;
      }
    }

    const ukSingle = body.match(/unique_key\s*=\s*['"]([^'"]+)['"]/i);
    if (ukSingle) {
      result.uniqueKey = ukSingle[1].trim();
    } else {
      const ukList = body.match(/unique_key\s*=\s*\[([^\]]+)\]/i);
      if (ukList) {
        const cols = ukList[1]
          .split(',')
          .map((s) => s.replace(/['"\s]/g, ''))
          .filter(Boolean);
        if (cols.length > 0) result.uniqueKey = cols.join(', ');
      }
    }

    const tagsMatch = body.match(/tags\s*=\s*\[([^\]]+)\]/i);
    if (tagsMatch) {
      for (const t of tagsMatch[1].split(',')) {
        const clean = t.replace(/['"\s]/g, '');
        if (clean) result.tags.push(clean);
      }
    }
  }
  return result;
}

function extractJinjaRefsAndSources(cleanSql: string): {
  refs: string[];
  sources: DbtSourceReference[];
} {
  const refs = new Set<string>();
  const sources: DbtSourceReference[] = [];
  const seenSources = new Set<string>();

  // {{ ref('model') }} ou {{ ref('package', 'model') }}
  const refRe = /\{\{\s*ref\s*\(\s*['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?\s*\)\s*\}\}/gi;
  let m: RegExpExecArray | null;
  while ((m = refRe.exec(cleanSql)) !== null) {
    const modelName = (m[2] ?? m[1]).trim();
    if (modelName) refs.add(modelName);
  }

  // {{ source('source_name', 'table_name') }}
  const sourceRe =
    /\{\{\s*source\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)\s*\}\}/gi;
  while ((m = sourceRe.exec(cleanSql)) !== null) {
    const sourceName = m[1].trim();
    const tableName = m[2].trim();
    const key = `${sourceName}.${tableName}`.toLowerCase();
    if (!seenSources.has(key)) {
      seenSources.add(key);
      sources.push({ sourceName, tableName });
    }
  }

  return { refs: Array.from(refs), sources };
}

const NON_TABLE_FROM_KEYWORDS = new Set([
  '__dbt_jinja_rel__',
  'select',
  'values',
  'unnest',
  'lateral',
  'generate_series',
  'range',
  'dual',
  'table',
  'only',
  'this',
]);

/**
 * Detecta referências de tabela hardcoded (`FROM raw.orders` ou `JOIN analytics.users`)
 * ignorando CTEs locais, placeholders Jinja e cláusulas `EXTRACT(... FROM ...)` / `IS DISTINCT FROM`.
 */
function detectHardcodedTableRefs(cleanSql: string): string[] {
  // Substitui expressões Jinja por marcador seguro
  let scrubbed = cleanSql
    .replace(/\{\{[\s\S]*?\}\}/g, ' __dbt_jinja_rel__ ')
    .replace(/\{%[\s\S]*?%\}/g, ' ');

  // Remove cláusulas SQL que contêm FROM sem referenciar tabela
  scrubbed = scrubbed
    .replace(/\bIS\s+(?:NOT\s+)?DISTINCT\s+FROM\b/gi, ' != ')
    .replace(/\bEXTRACT\s*\([^)]*\)/gi, ' 0 ')
    .replace(/\bTRIM\s*\([^)]*\)/gi, " '' ")
    .replace(/\bSUBSTRING\s*\([^)]*\)/gi, " '' ")
    .replace(/\bOVERLAY\s*\([^)]*\)/gi, " '' ");

  // Coleta CTEs declaradas no próprio arquivo
  const cteNames = new Set<string>();
  const cteRe = /(?:^|[\s,(])(?:WITH\s+(?:RECURSIVE\s+)?)?([A-Za-z_][A-Za-z0-9_]*)\s+AS\s*\(/gi;
  let cm: RegExpExecArray | null;
  while ((cm = cteRe.exec(scrubbed)) !== null) {
    cteNames.add(cm[1].toLowerCase());
  }

  const hardcoded = new Set<string>();
  const relRe = /\b(?:FROM|JOIN)\s+([A-Za-z0-9_"`[\].]+)/gi;
  let rm: RegExpExecArray | null;
  while ((rm = relRe.exec(scrubbed)) !== null) {
    const rawTarget = rm[1].trim();
    const cleaned = rawTarget.replace(/["`[\]]/g, '');
    const lower = cleaned.toLowerCase();

    if (!cleaned || NON_TABLE_FROM_KEYWORDS.has(lower)) continue;
    if (lower.startsWith('__dbt_jinja_rel__')) continue;
    if (cteNames.has(lower)) continue;

    // Se tem ponto (schema.table) ou nome literal não-CTE após FROM/JOIN
    hardcoded.add(cleaned);
  }

  return Array.from(hardcoded);
}

/**
 * Converte SQL com Jinja dbt em SQL sintaticamente válido para análise estática no `sqlLinterEngine`.
 */
export function sanitizeDbtSqlForLinter(rawSql: string): string {
  return rawSql
    .replace(/\{#[\s\S]*?#\}/g, ' ')
    .replace(/\{\{\s*config\s*\([\s\S]*?\)\s*\}\}/gi, ' ')
    .replace(
      /\{\{\s*ref\s*\(\s*['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?\s*\)\s*\}\}/gi,
      (_all, a: string, b?: string) => (b ?? a).trim()
    )
    .replace(
      /\{\{\s*source\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)\s*\}\}/gi,
      (_all, src: string, tbl: string) => `${src.trim()}__${tbl.trim()}`
    )
    .replace(/\{\{\s*this\s*\}\}/gi, '__dbt_this__')
    .replace(/\{\{[\s\S]*?\}\}/g, ' __dbt_expr__ ')
    .replace(/\{%[\s\S]*?%\}/g, ' ');
}

function collectFolderMaterializations(
  node: unknown,
  pathPrefix: string[],
  out: Map<string, DbtMaterialization>
): void {
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  const mat = obj['+materialized'] ?? obj.materialized;
  if (typeof mat === 'string') {
    const lower = mat.toLowerCase();
    if (lower === 'view' || lower === 'table' || lower === 'incremental' || lower === 'ephemeral') {
      out.set(pathPrefix.join('/'), lower);
    }
  }
  for (const [key, val] of Object.entries(obj)) {
    if (key.startsWith('+') || key === 'materialized') continue;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      collectFolderMaterializations(val, [...pathPrefix, key.toLowerCase()], out);
    }
  }
}

function resolveDefaultMaterialization(
  relPath: string,
  folderMats: Map<string, DbtMaterialization>
): DbtMaterialization {
  const parts = relPath.toLowerCase().split('/');
  // Tenta do caminho mais específico para o mais genérico (ex.: models/marts/core -> marts/core -> marts -> '')
  const withoutFile = parts.slice(0, -1);
  const subParts = withoutFile[0] === 'models' ? withoutFile.slice(1) : withoutFile;

  for (let len = subParts.length; len >= 0; len -= 1) {
    const key = subParts.slice(0, len).join('/');
    if (folderMats.has(key)) return folderMats.get(key)!;
  }
  return 'view';
}

interface ParsedModelDocMeta {
  description?: string;
  columns: DbtColumnDoc[];
  modelTests: string[];
  tags: string[];
}

/**
 * Parseia um conjunto de arquivos de projeto `dbt` (vindo do disco no Desktop,
 * `<input webkitdirectory>` na Web ou Projeto Demo) e constrói o grafo completo de lineage.
 */
export function parseDbtProjectFiles(
  rawFiles: DbtProjectFileEntry[],
  rootLabel = 'projeto_dbt'
): DbtProjectGraph {
  const files = stripCommonProjectPrefix(rawFiles);
  const warnings: string[] = [];

  let projectName = rootLabel;
  let projectVersion: string | undefined;
  const folderMats = new Map<string, DbtMaterialization>();

  // 1) dbt_project.yml
  const projEntry = files.find((f) => /^dbt_project\.ya?ml$/i.test(f.relativePath));
  if (projEntry) {
    try {
      const doc = yaml.load(projEntry.content) as Record<string, unknown> | null;
      if (doc && typeof doc === 'object') {
        if (typeof doc.name === 'string' && doc.name.trim()) {
          projectName = doc.name.trim();
        }
        if (typeof doc.version === 'string' || typeof doc.version === 'number') {
          projectVersion = String(doc.version);
        }
        if (doc.models && typeof doc.models === 'object') {
          const modelsCfg = doc.models as Record<string, unknown>;
          const projectBlock = modelsCfg[projectName] ?? Object.values(modelsCfg)[0];
          collectFolderMaterializations(projectBlock, [], folderMats);
        }
      }
    } catch (err) {
      warnings.push(
        `Falha ao ler dbt_project.yml: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  } else {
    warnings.push('Arquivo dbt_project.yml não encontrado na raiz selecionada (análise em modo heurístico).');
  }

  // 2) Arquivos YAML (sources, models docs/tests, exposures)
  const nodesById = new Map<string, DbtProjectNode>();
  const modelDocsByName = new Map<string, ParsedModelDocMeta>();
  const exposureEntries: Array<{
    name: string;
    description?: string;
    dependsOn: string[];
    relativePath: string;
  }> = [];

  for (const file of files) {
    if (!/\.ya?ml$/i.test(file.relativePath)) continue;
    if (/^(dbt_project|packages|profiles|dependencies)\.ya?ml$/i.test(file.relativePath)) continue;

    try {
      const parsed = yaml.load(file.content) as Record<string, unknown> | null;
      if (!parsed || typeof parsed !== 'object') continue;

      // Sources
      if (Array.isArray(parsed.sources)) {
        for (const srcObj of parsed.sources) {
          if (!srcObj || typeof srcObj !== 'object') continue;
          const srcRec = srcObj as Record<string, unknown>;
          const srcName = typeof srcRec.name === 'string' ? srcRec.name.trim() : '';
          if (!srcName || !Array.isArray(srcRec.tables)) continue;

          for (const tblObj of srcRec.tables) {
            if (!tblObj || typeof tblObj !== 'object') continue;
            const tblRec = tblObj as Record<string, unknown>;
            const tblName = typeof tblRec.name === 'string' ? tblRec.name.trim() : '';
            if (!tblName) continue;

            const cols: DbtColumnDoc[] = [];
            const allTests: string[] = extractTestsFromYamlObj(tblRec);
            if (Array.isArray(tblRec.columns)) {
              for (const colObj of tblRec.columns) {
                if (!colObj || typeof colObj !== 'object') continue;
                const colRec = colObj as Record<string, unknown>;
                const colName = typeof colRec.name === 'string' ? colRec.name.trim() : '';
                if (!colName) continue;
                const cTests = extractTestsFromYamlObj(colRec);
                allTests.push(...cTests);
                cols.push({
                  name: colName,
                  description:
                    typeof colRec.description === 'string' ? colRec.description.trim() : undefined,
                  tests: cTests,
                });
              }
            }

            const id = `source.${srcName}.${tblName}`;
            nodesById.set(id, {
              id,
              name: `${srcName}.${tblName}`,
              sourceName: srcName,
              layer: 'source',
              materialization: 'source',
              relativePath: file.relativePath,
              description:
                typeof tblRec.description === 'string'
                  ? tblRec.description.trim()
                  : typeof srcRec.description === 'string'
                    ? srcRec.description.trim()
                    : undefined,
              hasSchemaDoc: true,
              columns: cols,
              modelTests: allTests,
              refs: [],
              sources: [],
              hardcodedTables: [],
              tags: [],
            });
          }
        }
      }

      // Models & Snapshots docs
      const docLists = [
        ...(Array.isArray(parsed.models) ? parsed.models : []),
        ...(Array.isArray(parsed.snapshots) ? parsed.snapshots : []),
        ...(Array.isArray(parsed.seeds) ? parsed.seeds : []),
      ];
      for (const mObj of docLists) {
        if (!mObj || typeof mObj !== 'object') continue;
        const mRec = mObj as Record<string, unknown>;
        const mName = typeof mRec.name === 'string' ? mRec.name.trim() : '';
        if (!mName) continue;

        const cols: DbtColumnDoc[] = [];
        const modelTests = extractTestsFromYamlObj(mRec);
        if (Array.isArray(mRec.columns)) {
          for (const colObj of mRec.columns) {
            if (!colObj || typeof colObj !== 'object') continue;
            const colRec = colObj as Record<string, unknown>;
            const colName = typeof colRec.name === 'string' ? colRec.name.trim() : '';
            if (!colName) continue;
            const cTests = extractTestsFromYamlObj(colRec);
            modelTests.push(...cTests);
            cols.push({
              name: colName,
              description:
                typeof colRec.description === 'string' ? colRec.description.trim() : undefined,
              tests: cTests,
            });
          }
        }

        const tags = Array.isArray(mRec.tags)
          ? mRec.tags.filter((t): t is string => typeof t === 'string')
          : [];

        modelDocsByName.set(mName.toLowerCase(), {
          description:
            typeof mRec.description === 'string' && mRec.description.trim()
              ? mRec.description.trim()
              : undefined,
          columns: cols,
          modelTests,
          tags,
        });
      }

      // Exposures
      if (Array.isArray(parsed.exposures)) {
        for (const expObj of parsed.exposures) {
          if (!expObj || typeof expObj !== 'object') continue;
          const expRec = expObj as Record<string, unknown>;
          const expName = typeof expRec.name === 'string' ? expRec.name.trim() : '';
          if (!expName) continue;
          const deps = Array.isArray(expRec.depends_on)
            ? expRec.depends_on.filter((d): d is string => typeof d === 'string')
            : [];
          exposureEntries.push({
            name: expName,
            description:
              typeof expRec.description === 'string' ? expRec.description.trim() : undefined,
            dependsOn: deps,
            relativePath: file.relativePath,
          });
        }
      }
    } catch (err) {
      warnings.push(
        `YAML inválido em ${file.relativePath}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // 3) Seeds (.csv em seeds/)
  for (const file of files) {
    if (!/^seeds\/.*\.csv$/i.test(file.relativePath)) continue;
    const name = baseNameWithoutExt(file.relativePath);
    const doc = modelDocsByName.get(name.toLowerCase());
    const id = `seed.${name}`;
    nodesById.set(id, {
      id,
      name,
      layer: 'seed',
      materialization: 'seed',
      relativePath: file.relativePath,
      description: doc?.description,
      hasSchemaDoc: Boolean(doc),
      columns: doc?.columns ?? [],
      modelTests: doc?.modelTests ?? [],
      refs: [],
      sources: [],
      hardcodedTables: [],
      tags: doc?.tags ?? [],
    });
  }

  // 4) Modelos (.sql em models/) e Snapshots (.sql em snapshots/)
  for (const file of files) {
    if (!/\.sql$/i.test(file.relativePath)) continue;
    const lowerPath = file.relativePath.toLowerCase();
    const isModel = lowerPath.startsWith('models/');
    const isSnapshot = lowerPath.startsWith('snapshots/');
    if (!isModel && !isSnapshot) continue;

    const cleanSql = stripSqlAndJinjaComments(file.content);

    // Snapshot pode declarar {% snapshot my_snap %} com nome próprio
    let name = baseNameWithoutExt(file.relativePath);
    if (isSnapshot) {
      const snapNameMatch = cleanSql.match(/\{%-?\s*snapshot\s+([A-Za-z0-9_]+)\s*-?%\}/i);
      if (snapNameMatch) name = snapNameMatch[1].trim();
    }

    const cfg = parseDbtConfigFromSql(cleanSql);
    const { refs, sources } = extractJinjaRefsAndSources(cleanSql);
    const hardcodedTables = detectHardcodedTableRefs(cleanSql);
    const doc = modelDocsByName.get(name.toLowerCase());

    const layer: DbtNodeLayer = isSnapshot ? 'snapshot' : classifyModelLayer(name, file.relativePath);
    const materialization: DbtMaterialization = isSnapshot
      ? 'snapshot'
      : cfg.materialized ?? resolveDefaultMaterialization(file.relativePath, folderMats);

    const id = `${isSnapshot ? 'snapshot' : 'model'}.${name}`;
    nodesById.set(id, {
      id,
      name,
      layer,
      materialization,
      relativePath: file.relativePath,
      description: doc?.description,
      rawSql: file.content,
      uniqueKey: cfg.uniqueKey,
      hasSchemaDoc: Boolean(doc),
      columns: doc?.columns ?? [],
      modelTests: doc?.modelTests ?? [],
      refs,
      sources,
      hardcodedTables,
      tags: Array.from(new Set([...(doc?.tags ?? []), ...cfg.tags])),
    });
  }

  // 5) Manifest opcional (target/manifest.json) para enriquecer projetos compilados
  let loadedFromManifest = false;
  const manifestFile = files.find((f) => /(^|\/)target\/manifest\.json$/i.test(f.relativePath));
  if (manifestFile) {
    try {
      const manifest = JSON.parse(manifestFile.content) as {
        nodes?: Record<string, Record<string, unknown>>;
        sources?: Record<string, Record<string, unknown>>;
      };
      if (manifest && typeof manifest === 'object') {
        loadedFromManifest = true;

        if (manifest.sources) {
          for (const srcRec of Object.values(manifest.sources)) {
            const srcName = String(srcRec.source_name ?? '');
            const tblName = String(srcRec.name ?? '');
            if (!srcName || !tblName) continue;
            const id = `source.${srcName}.${tblName}`;
            if (!nodesById.has(id)) {
              nodesById.set(id, {
                id,
                name: `${srcName}.${tblName}`,
                sourceName: srcName,
                layer: 'source',
                materialization: 'source',
                description: typeof srcRec.description === 'string' ? srcRec.description : undefined,
                hasSchemaDoc: true,
                columns: [],
                modelTests: [],
                refs: [],
                sources: [],
                hardcodedTables: [],
                tags: [],
              });
            }
          }
        }

        if (manifest.nodes) {
          for (const mRec of Object.values(manifest.nodes)) {
            const resourceType = String(mRec.resource_type ?? '');
            if (resourceType !== 'model' && resourceType !== 'snapshot' && resourceType !== 'seed') {
              continue;
            }
            const name = String(mRec.name ?? '');
            if (!name) continue;
            const id = `${resourceType}.${name}`;
            const existing = nodesById.get(id);
            const cfgObj = (mRec.config ?? {}) as Record<string, unknown>;
            const matRaw = typeof cfgObj.materialized === 'string' ? cfgObj.materialized.toLowerCase() : undefined;
            const mat: DbtMaterialization =
              resourceType === 'snapshot'
                ? 'snapshot'
                : resourceType === 'seed'
                  ? 'seed'
                  : matRaw === 'view' || matRaw === 'table' || matRaw === 'incremental' || matRaw === 'ephemeral'
                    ? matRaw
                    : existing?.materialization ?? 'view';

            const uniqueKey =
              typeof cfgObj.unique_key === 'string'
                ? cfgObj.unique_key
                : Array.isArray(cfgObj.unique_key)
                  ? cfgObj.unique_key.map(String).join(', ')
                  : existing?.uniqueKey;

            const rawSql =
              typeof mRec.raw_code === 'string'
                ? mRec.raw_code
                : typeof mRec.raw_sql === 'string'
                  ? mRec.raw_sql
                  : existing?.rawSql;

            if (existing) {
              existing.materialization = mat;
              if (uniqueKey) existing.uniqueKey = uniqueKey;
              if (!existing.description && typeof mRec.description === 'string' && mRec.description) {
                existing.description = mRec.description;
              }
            } else {
              const relPath =
                typeof mRec.original_file_path === 'string' ? mRec.original_file_path : undefined;
              const cleanSql = rawSql ? stripSqlAndJinjaComments(rawSql) : '';
              const extracted = cleanSql ? extractJinjaRefsAndSources(cleanSql) : { refs: [], sources: [] };
              nodesById.set(id, {
                id,
                name,
                layer: resourceType === 'snapshot' ? 'snapshot' : resourceType === 'seed' ? 'seed' : classifyModelLayer(name, relPath),
                materialization: mat,
                relativePath: relPath,
                description: typeof mRec.description === 'string' && mRec.description ? mRec.description : undefined,
                rawSql,
                uniqueKey,
                hasSchemaDoc: Boolean(mRec.description),
                columns: [],
                modelTests: [],
                refs: extracted.refs,
                sources: extracted.sources,
                hardcodedTables: cleanSql ? detectHardcodedTableRefs(cleanSql) : [],
                tags: Array.isArray(mRec.tags) ? mRec.tags.map(String) : [],
              });
            }
          }
        }
      }
    } catch (err) {
      warnings.push(
        `Falha ao ler target/manifest.json: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // 6) Exposures
  for (const exp of exposureEntries) {
    const refs: string[] = [];
    const sources: DbtSourceReference[] = [];
    for (const dep of exp.dependsOn) {
      const refM = dep.match(/ref\s*\(\s*['"]([^'"]+)['"]\s*\)/i);
      if (refM) {
        refs.push(refM[1].trim());
        continue;
      }
      const srcM = dep.match(/source\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)/i);
      if (srcM) {
        sources.push({ sourceName: srcM[1].trim(), tableName: srcM[2].trim() });
      }
    }
    const id = `exposure.${exp.name}`;
    nodesById.set(id, {
      id,
      name: exp.name,
      layer: 'exposure',
      materialization: 'exposure',
      relativePath: exp.relativePath,
      description: exp.description,
      hasSchemaDoc: true,
      columns: [],
      modelTests: [],
      refs,
      sources,
      hardcodedTables: [],
      tags: [],
    });
  }

  // 7) Construir mapa de lookup nome -> node.id e arestas
  const nodeIdByShortName = new Map<string, string>();
  for (const node of nodesById.values()) {
    if (node.layer !== 'source' && node.layer !== 'exposure') {
      nodeIdByShortName.set(node.name.toLowerCase(), node.id);
    }
  }

  const edges: DbtProjectEdge[] = [];
  const seenEdge = new Set<string>();

  for (const node of Array.from(nodesById.values())) {
    // Arestas de sources -> node
    for (const src of node.sources) {
      const srcId = `source.${src.sourceName}.${src.tableName}`;
      if (!nodesById.has(srcId)) {
        // Source referenciado no SQL mesmo sem sources.yml declarado
        nodesById.set(srcId, {
          id: srcId,
          name: `${src.sourceName}.${src.tableName}`,
          sourceName: src.sourceName,
          layer: 'source',
          materialization: 'source',
          hasSchemaDoc: false,
          columns: [],
          modelTests: [],
          refs: [],
          sources: [],
          hardcodedTables: [],
          tags: [],
        });
      }
      const sig = `${srcId}->${node.id}`;
      if (!seenEdge.has(sig)) {
        seenEdge.add(sig);
        edges.push({
          id: `e_${srcId}__${node.id}`,
          source: srcId,
          target: node.id,
          kind: node.layer === 'exposure' ? 'exposure_ref' : 'source_ref',
        });
      }
    }

    // Arestas de models/seeds/snapshots -> node
    for (const refName of node.refs) {
      const targetUpstreamId = nodeIdByShortName.get(refName.toLowerCase());
      if (!targetUpstreamId || targetUpstreamId === node.id) continue;
      const sig = `${targetUpstreamId}->${node.id}`;
      if (!seenEdge.has(sig)) {
        seenEdge.add(sig);
        edges.push({
          id: `e_${targetUpstreamId}__${node.id}`,
          source: targetUpstreamId,
          target: node.id,
          kind: node.layer === 'exposure' ? 'exposure_ref' : 'model_ref',
        });
      }
    }
  }

  const nodes = Array.from(nodesById.values());
  const modelNodes = nodes.filter(
    (n) => n.layer === 'staging' || n.layer === 'intermediate' || n.layer === 'mart' || n.layer === 'other'
  );

  return {
    projectName,
    projectVersion,
    rootLabel,
    loadedFromManifest,
    nodes,
    edges,
    parseWarnings: warnings,
    stats: {
      totalModels: modelNodes.length,
      totalSources: nodes.filter((n) => n.layer === 'source').length,
      totalSnapshots: nodes.filter((n) => n.layer === 'snapshot').length,
      totalSeeds: nodes.filter((n) => n.layer === 'seed').length,
      totalExposures: nodes.filter((n) => n.layer === 'exposure').length,
      documentedModels: modelNodes.filter((n) => n.hasSchemaDoc && Boolean(n.description)).length,
      testedModels: modelNodes.filter((n) => n.modelTests.length > 0).length,
    },
  };
}

/**
 * Calcula todos os nós e arestas Upstream (ancestrais) e Downstream (dependentes)
 * de um nó selecionado no DAG do dbt.
 */
export function computeDbtLineage(
  graph: DbtProjectGraph,
  selectedNodeId: string
): {
  upstream: Set<string>;
  downstream: Set<string>;
  edgeIds: Set<string>;
} {
  const upstream = new Set<string>();
  const downstream = new Set<string>();
  const edgeIds = new Set<string>();

  const parents = new Map<string, Array<{ id: string; edgeId: string }>>();
  const children = new Map<string, Array<{ id: string; edgeId: string }>>();
  for (const e of graph.edges) {
    const p = parents.get(e.target) ?? [];
    p.push({ id: e.source, edgeId: e.id });
    parents.set(e.target, p);

    const c = children.get(e.source) ?? [];
    c.push({ id: e.target, edgeId: e.id });
    children.set(e.source, c);
  }

  // BFS Upstream
  const upQueue = [selectedNodeId];
  const upVisited = new Set<string>([selectedNodeId]);
  while (upQueue.length > 0) {
    const cur = upQueue.shift()!;
    for (const par of parents.get(cur) ?? []) {
      edgeIds.add(par.edgeId);
      if (!upVisited.has(par.id)) {
        upVisited.add(par.id);
        upstream.add(par.id);
        upQueue.push(par.id);
      }
    }
  }

  // BFS Downstream
  const downQueue = [selectedNodeId];
  const downVisited = new Set<string>([selectedNodeId]);
  while (downQueue.length > 0) {
    const cur = downQueue.shift()!;
    for (const ch of children.get(cur) ?? []) {
      edgeIds.add(ch.edgeId);
      if (!downVisited.has(ch.id)) {
        downVisited.add(ch.id);
        downstream.add(ch.id);
        downQueue.push(ch.id);
      }
    }
  }

  return { upstream, downstream, edgeIds };
}
