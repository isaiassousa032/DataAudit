import type { TableSchemaInfo } from '@/core/engine/types';
import type {
  ModelColumn,
  ModelRelationship,
  ModelTable,
  SchemaModelGraph,
  TableModelRole,
} from '@/core/types';
import { isNumericDuckType } from './schemaDriftEngine';

const PII_COL_NAME_RE =
  /(^|_)(cpf|cnpj|rg|ssn|email|e_mail|mail|phone|telefone|celular|mobile|whatsapp|nome_completo|full_name|endereco|address|cep|zip_code|credit_card|cartao|iban|pix|birth_date|data_nascimento)($|_)/i;

const MEASURE_COL_NAME_RE =
  /(^|_)(amount|total|revenue|receita|valor|net_amount|gross|price|preco|cost|custo|qty|quantity|quantidade|units|discount|desconto|tax|imposto|margin|profit|lucro|score|volume)($|_)/i;

function cleanIdent(raw: string): string {
  return raw.trim().replace(/^["`[\]]+|["`[\]]+$/g, '');
}

function normalizeTableRef(raw: string): string {
  const parts = raw
    .trim()
    .split('.')
    .map((p) => cleanIdent(p))
    .filter(Boolean);
  return parts[parts.length - 1] ?? cleanIdent(raw);
}

function singularizeToken(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/^(dim_|fct_|fact_|stg_|raw_|bronze_|silver_|gold_|brg_|bridge_|demo_|tb_|tbl_)/, '');
  if (base.endsWith('ies') && base.length > 4) return `${base.slice(0, -3)}y`;
  if (base.endsWith('es') && /(ches|shes|xes|zes|ses)$/.test(base)) return base.slice(0, -2);
  if (base.endsWith('s') && base.length > 3 && !base.endsWith('ss') && !base.endsWith('us')) {
    return base.slice(0, -1);
  }
  return base;
}

export function isSuspectPiiColumnName(colName: string): boolean {
  return PII_COL_NAME_RE.test(colName);
}

export function classifyTableRole(
  tableName: string,
  columns: ModelColumn[],
  outRefCount: number,
  inRefCount: number
): TableModelRole {
  const lower = tableName.toLowerCase();
  if (/^(fct_|fact_|fato_|f_)/.test(lower)) return 'fact';
  if (/^(dim_|d_)/.test(lower)) return 'dimension';
  if (/^(stg_|raw_|bronze_|landing_|src_)/.test(lower)) return 'staging';
  if (/^(brg_|bridge_|rel_|map_|junction_)/.test(lower)) return 'bridge';

  const measureCount = columns.filter(
    (c) => !c.isPrimaryKey && !c.isForeignKey && MEASURE_COL_NAME_RE.test(c.name) && isNumericDuckType(c.type)
  ).length;

  if (outRefCount >= 2 && measureCount >= 1) return 'fact';
  if (outRefCount >= 2 && columns.length <= outRefCount + 2) return 'bridge';
  if (inRefCount >= 1 && outRefCount <= 1 && measureCount === 0) return 'dimension';
  if (measureCount >= 2 && outRefCount >= 1) return 'fact';
  if (inRefCount >= 1) return 'dimension';
  return 'unknown';
}

function finalizeModelRolesAndFlags(
  tables: ModelTable[],
  relationships: ModelRelationship[],
  sourceMode: SchemaModelGraph['sourceMode'],
  parseWarnings: string[]
): SchemaModelGraph {
  const outCount = new Map<string, number>();
  const inCount = new Map<string, number>();
  const fkSet = new Set<string>();

  for (const rel of relationships) {
    outCount.set(rel.fromTable, (outCount.get(rel.fromTable) ?? 0) + 1);
    inCount.set(rel.toTable, (inCount.get(rel.toTable) ?? 0) + 1);
    fkSet.add(`${rel.fromTable.toLowerCase()}.${rel.fromColumn.toLowerCase()}`);
  }

  const enrichedTables = tables.map((tbl) => {
    const cols = tbl.columns.map((col) => ({
      ...col,
      isForeignKey:
        col.isForeignKey || fkSet.has(`${tbl.name.toLowerCase()}.${col.name.toLowerCase()}`),
      isPiiSuspect: col.isPiiSuspect || isSuspectPiiColumnName(col.name),
    }));
    const role = classifyTableRole(
      tbl.name,
      cols,
      outCount.get(tbl.name) ?? 0,
      inCount.get(tbl.name) ?? 0
    );
    return { ...tbl, columns: cols, role };
  });

  return {
    sourceMode,
    tables: enrichedTables,
    relationships,
    parseWarnings,
  };
}

/**
 * Divide itens separados por vírgula respeitando parênteses aninhados (ex.: DECIMAL(10, 2)).
 */
function splitTopLevelCommas(body: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let current = '';

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        if (current.trim()) items.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

/**
 * Extrai bloco entre parênteses balanceados a partir do índice do '(' inicial.
 */
function extractBalancedParens(sql: string, openIdx: number): { content: string; endIdx: number } | null {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = openIdx; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          return { content: sql.slice(openIdx + 1, i), endIdx: i };
        }
      }
    }
  }
  return null;
}

/**
 * Parser determinístico pure-TS de SQL DDL (`CREATE TABLE`, `PRIMARY KEY`, `FOREIGN KEY`, `REFERENCES`, `ALTER TABLE`).
 */
export function parseSqlDdlToModel(ddlText: string): SchemaModelGraph {
  const warnings: string[] = [];
  const cleaned = ddlText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');

  const tables: ModelTable[] = [];
  const relationships: ModelRelationship[] = [];
  const createRe =
    /CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_"`[\].]+)\s*\(/gi;

  let match: RegExpExecArray | null;
  let relIdx = 0;

  while ((match = createRe.exec(cleaned)) !== null) {
    const rawName = match[1];
    const tableName = normalizeTableRef(rawName);
    const openParenIdx = match.index + match[0].length - 1;
    const balanced = extractBalancedParens(cleaned, openParenIdx);
    if (!balanced) {
      warnings.push(`Parênteses não balanceados em CREATE TABLE ${tableName}.`);
      continue;
    }

    const parts = splitTopLevelCommas(balanced.content);
    const cols: ModelColumn[] = [];
    const tablePkCols = new Set<string>();

    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;

      // Table-level PRIMARY KEY (...)
      const pkConstraint = trimmed.match(
        /^(?:CONSTRAINT\s+[A-Za-z0-9_"`]+\s+)?PRIMARY\s+KEY\s*\(([^)]+)\)/i
      );
      if (pkConstraint) {
        for (const c of pkConstraint[1].split(',')) {
          tablePkCols.add(cleanIdent(c).toLowerCase());
        }
        continue;
      }

      // Table-level FOREIGN KEY (...) REFERENCES target(col)
      const fkConstraint = trimmed.match(
        /^(?:CONSTRAINT\s+[A-Za-z0-9_"`]+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+([A-Za-z0-9_"`[\].]+)\s*\(([^)]+)\)/i
      );
      if (fkConstraint) {
        const fromCols = fkConstraint[1].split(',').map((c) => cleanIdent(c));
        const toTable = normalizeTableRef(fkConstraint[2]);
        const toCols = fkConstraint[3].split(',').map((c) => cleanIdent(c));
        for (let i = 0; i < fromCols.length; i++) {
          const fc = fromCols[i];
          const tc = toCols[i] ?? toCols[0] ?? 'id';
          relIdx += 1;
          relationships.push({
            id: `rel_${relIdx}_${tableName}_${fc}`,
            fromTable: tableName,
            fromColumn: fc,
            toTable,
            toColumn: tc,
            cardinality: 'N:1',
          });
        }
        continue;
      }

      // Ignora outras constraints puras (UNIQUE (...), CHECK (...), INDEX ...)
      if (/^(?:CONSTRAINT|UNIQUE|CHECK|INDEX|KEY)\b/i.test(trimmed)) {
        continue;
      }

      // Definição de coluna: col_name TYPE(...) [constraints]
      const colMatch = trimmed.match(
        /^([A-Za-z0-9_"`[\]]+)\s+([A-Za-z][A-Za-z0-9_]*(?:\s*\([^)]*\))?(?:\s+(?:WITH|WITHOUT)\s+TIME\s+ZONE)?)(.*)$/i
      );
      if (!colMatch) continue;

      const colName = cleanIdent(colMatch[1]);
      const colType = colMatch[2].trim().toUpperCase();
      const rest = colMatch[3] ?? '';

      const isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
      const isNotNull = isPk || /\bNOT\s+NULL\b/i.test(rest);
      const isUnique = isPk || /\bUNIQUE\b/i.test(rest);

      const inlineRef = rest.match(
        /\bREFERENCES\s+([A-Za-z0-9_"`[\].]+)\s*(?:\(([^)]+)\))?/i
      );
      let isFk = false;
      if (inlineRef) {
        isFk = true;
        const toTable = normalizeTableRef(inlineRef[1]);
        const toColumn = inlineRef[2] ? cleanIdent(inlineRef[2].split(',')[0]) : 'id';
        relIdx += 1;
        relationships.push({
          id: `rel_${relIdx}_${tableName}_${colName}`,
          fromTable: tableName,
          fromColumn: colName,
          toTable,
          toColumn,
          cardinality: 'N:1',
        });
      }

      cols.push({
        name: colName,
        type: colType,
        isPrimaryKey: isPk,
        isForeignKey: isFk,
        isNullable: !isNotNull,
        isUnique,
        isPiiSuspect: isSuspectPiiColumnName(colName),
      });
    }

    for (const c of cols) {
      if (tablePkCols.has(c.name.toLowerCase())) {
        c.isPrimaryKey = true;
        c.isNullable = false;
      }
    }

    tables.push({
      id: tableName,
      name: tableName,
      role: 'unknown',
      columns: cols,
      sourceKind: 'ddl',
    });

    createRe.lastIndex = balanced.endIdx + 1;
  }

  // Standalone ALTER TABLE t ADD [CONSTRAINT x] FOREIGN KEY (col) REFERENCES target(col)
  const alterFkRe =
    /ALTER\s+TABLE\s+([A-Za-z0-9_"`[\].]+)\s+ADD\s+(?:CONSTRAINT\s+[A-Za-z0-9_"`]+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+([A-Za-z0-9_"`[\].]+)\s*\(([^)]+)\)/gi;
  let alterMatch: RegExpExecArray | null;
  while ((alterMatch = alterFkRe.exec(cleaned)) !== null) {
    const fromTable = normalizeTableRef(alterMatch[1]);
    const fromCol = cleanIdent(alterMatch[2].split(',')[0]);
    const toTable = normalizeTableRef(alterMatch[3]);
    const toCol = cleanIdent(alterMatch[4].split(',')[0]);
    relIdx += 1;
    relationships.push({
      id: `rel_${relIdx}_${fromTable}_${fromCol}`,
      fromTable,
      fromColumn: fromCol,
      toTable,
      toColumn: toCol,
      cardinality: 'N:1',
    });
  }

  if (tables.length === 0) {
    warnings.push('Nenhuma instrução CREATE TABLE válida encontrada no script DDL.');
  }

  return finalizeModelRolesAndFlags(tables, relationships, 'ddl', warnings);
}

/**
 * Parser determinístico pure-TS de DBML (formato dbdiagram.io: `Table ... { ... }` e `Ref: a.b > c.d`).
 */
export function parseDbmlToModel(dbmlText: string): SchemaModelGraph {
  const warnings: string[] = [];
  const cleaned = dbmlText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, '');

  const tables: ModelTable[] = [];
  const relationships: ModelRelationship[] = [];
  const aliasToTable = new Map<string, string>();
  let relIdx = 0;

  const tableBlockRe =
    /\bTable\s+([A-Za-z0-9_"`[\].]+)(?:\s+as\s+([A-Za-z0-9_]+))?(?:\s*\[[^\]]*\])?\s*\{([\s\S]*?)\}/gi;

  let m: RegExpExecArray | null;
  while ((m = tableBlockRe.exec(cleaned)) !== null) {
    const tableName = normalizeTableRef(m[1]);
    const alias = m[2]?.trim();
    if (alias) aliasToTable.set(alias.toLowerCase(), tableName);
    aliasToTable.set(tableName.toLowerCase(), tableName);

    const body = m[3];
    const cols: ModelColumn[] = [];
    const lines = body.split(/\r?\n/);

    let inIndexesBlock = false;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/^indexes\s*\{/i.test(line)) {
        inIndexesBlock = true;
        continue;
      }
      if (inIndexesBlock) {
        if (line.includes('}')) inIndexesBlock = false;
        continue;
      }
      if (/^Note\s*:/i.test(line)) continue;

      const colMatch = line.match(
        /^([A-Za-z0-9_"`]+)\s+([A-Za-z][A-Za-z0-9_]*(?:\([^)]*\))?)(?:\s*\[([^\]]*)\])?/
      );
      if (!colMatch) continue;

      const colName = cleanIdent(colMatch[1]);
      const colType = colMatch[2].trim().toUpperCase();
      const attrs = colMatch[3] ?? '';

      const isPk = /\b(pk|primary\s+key)\b/i.test(attrs);
      const isNotNull = isPk || /\bnot\s+null\b/i.test(attrs);
      const isUnique = isPk || /\bunique\b/i.test(attrs);
      let isFk = false;

      const inlineRef = attrs.match(
        /\bref\s*:\s*([<>-]+)\s*([A-Za-z0-9_"`[\].]+)\.([A-Za-z0-9_"`]+)/i
      );
      if (inlineRef) {
        const op = inlineRef[1].trim();
        const refTable = normalizeTableRef(inlineRef[2]);
        const refCol = cleanIdent(inlineRef[3]);
        relIdx += 1;
        if (op === '<') {
          relationships.push({
            id: `rel_${relIdx}_${refTable}_${refCol}`,
            fromTable: refTable,
            fromColumn: refCol,
            toTable: tableName,
            toColumn: colName,
            cardinality: 'N:1',
          });
        } else {
          isFk = true;
          relationships.push({
            id: `rel_${relIdx}_${tableName}_${colName}`,
            fromTable: tableName,
            fromColumn: colName,
            toTable: refTable,
            toColumn: refCol,
            cardinality: op === '-' ? '1:1' : op === '<>' ? 'N:N' : 'N:1',
          });
        }
      }

      cols.push({
        name: colName,
        type: colType,
        isPrimaryKey: isPk,
        isForeignKey: isFk,
        isNullable: !isNotNull,
        isUnique,
        isPiiSuspect: isSuspectPiiColumnName(colName),
      });
    }

    tables.push({
      id: tableName,
      name: tableName,
      role: 'unknown',
      columns: cols,
      sourceKind: 'dbml',
    });
  }

  // Standalone Ref: a.col > b.col
  const refRe =
    /\bRef(?:\s+[A-Za-z0-9_"`]+)?\s*:\s*([A-Za-z0-9_"`[\].]+)\.([A-Za-z0-9_"`]+)\s*(<>|[<>-])\s*([A-Za-z0-9_"`[\].]+)\.([A-Za-z0-9_"`]+)/gi;
  let refMatch: RegExpExecArray | null;
  while ((refMatch = refRe.exec(cleaned)) !== null) {
    const leftRaw = normalizeTableRef(refMatch[1]);
    const leftTable = aliasToTable.get(leftRaw.toLowerCase()) ?? leftRaw;
    const leftCol = cleanIdent(refMatch[2]);
    const op = refMatch[3].trim();
    const rightRaw = normalizeTableRef(refMatch[4]);
    const rightTable = aliasToTable.get(rightRaw.toLowerCase()) ?? rightRaw;
    const rightCol = cleanIdent(refMatch[5]);

    relIdx += 1;
    if (op === '<') {
      // left (1) < right (N) -> FK está em right apontando para left
      relationships.push({
        id: `rel_${relIdx}_${rightTable}_${rightCol}`,
        fromTable: rightTable,
        fromColumn: rightCol,
        toTable: leftTable,
        toColumn: leftCol,
        cardinality: 'N:1',
      });
    } else {
      relationships.push({
        id: `rel_${relIdx}_${leftTable}_${leftCol}`,
        fromTable: leftTable,
        fromColumn: leftCol,
        toTable: rightTable,
        toColumn: rightCol,
        cardinality: op === '-' ? '1:1' : op === '<>' ? 'N:N' : 'N:1',
      });
    }
  }

  if (tables.length === 0) {
    warnings.push('Nenhum bloco "Table ..." válido encontrado no script DBML.');
  }

  return finalizeModelRolesAndFlags(tables, relationships, 'dbml', warnings);
}

/**
 * Extrai o modelo relacional diretamente do catálogo DuckDB vivo, inferindo PKs e FKs por convenção.
 */
export function extractModelFromDuckdbTables(schemaTables: TableSchemaInfo[]): SchemaModelGraph {
  const warnings: string[] = [];
  const rawTables: ModelTable[] = [];

  // Mapa singular -> { tableName, pkCol } para inferência de FK
  const targetLookup = new Map<string, { tableName: string; pkCol: string }>();

  for (const tbl of schemaTables) {
    const shortName = tbl.tableName.split('.').pop() ?? tbl.tableName;
    const noPrefix = shortName
      .toLowerCase()
      .replace(/^(dim_|fct_|fact_|stg_|raw_|bronze_|silver_|gold_|brg_|bridge_|demo_|tb_|tbl_)/, '');
    const singular = singularizeToken(shortName);

    const pkColName =
      tbl.columns.find((c) => c.name.toLowerCase() === `${singular}_id`)?.name ??
      tbl.columns.find((c) => c.name.toLowerCase() === `${singular}_sk`)?.name ??
      tbl.columns.find((c) => c.name.toLowerCase() === `${noPrefix}_id`)?.name ??
      tbl.columns.find((c) => c.name.toLowerCase() === `${noPrefix}_sk`)?.name ??
      tbl.columns.find((c) => c.name.toLowerCase() === 'id')?.name ??
      null;

    if (pkColName) {
      targetLookup.set(singular, { tableName: tbl.tableName, pkCol: pkColName });
      targetLookup.set(noPrefix, { tableName: tbl.tableName, pkCol: pkColName });
      targetLookup.set(shortName.toLowerCase(), { tableName: tbl.tableName, pkCol: pkColName });
    }

    rawTables.push({
      id: tbl.tableName,
      name: tbl.tableName,
      role: 'unknown',
      rowCount: tbl.rowCount,
      sourceKind: 'duckdb',
      columns: tbl.columns.map((c) => ({
        name: c.name,
        type: c.type,
        isPrimaryKey: pkColName !== null && c.name === pkColName,
        isForeignKey: false,
        isNullable: c.nullable,
        isUnique: pkColName !== null && c.name === pkColName,
        isPiiSuspect: isSuspectPiiColumnName(c.name),
      })),
    });
  }

  // Inferir relacionamentos FK via padrão <entidade>_id / <entidade>_sk
  const relationships: ModelRelationship[] = [];
  const seenEdge = new Set<string>();
  let relIdx = 0;

  for (const tbl of rawTables) {
    const shortName = tbl.name.split('.').pop() ?? tbl.name;
    const noPrefix = shortName
      .toLowerCase()
      .replace(/^(dim_|fct_|fact_|stg_|raw_|bronze_|silver_|gold_|brg_|bridge_|demo_|tb_|tbl_)/, '');
    const ownSingular = singularizeToken(shortName);
    for (const col of tbl.columns) {
      const m = col.name.toLowerCase().match(/^([a-z0-9_]+)_(id|sk|key)$/);
      if (!m) continue;
      const prefix = m[1];
      if ((prefix === ownSingular || prefix === noPrefix) && col.isPrimaryKey) continue;

      const target = targetLookup.get(prefix) ?? targetLookup.get(singularizeToken(prefix));
      if (!target || target.tableName === tbl.name) continue;

      const edgeSig = `${tbl.name}.${col.name}->${target.tableName}.${target.pkCol}`;
      if (seenEdge.has(edgeSig)) continue;
      seenEdge.add(edgeSig);

      relIdx += 1;
      relationships.push({
        id: `rel_inferred_${relIdx}`,
        fromTable: tbl.name,
        fromColumn: col.name,
        toTable: target.tableName,
        toColumn: target.pkCol,
        cardinality: 'N:1',
        inferred: true,
      });
    }
  }

  if (rawTables.length === 0) {
    warnings.push('Nenhuma tabela carregada na sessão DuckDB atual.');
  }

  return finalizeModelRolesAndFlags(rawTables, relationships, 'duckdb', warnings);
}

/**
 * Exporta qualquer `SchemaModelGraph` (inclusive extraído de `.duckdb` ou DDL) para script DBML limpo.
 */
export function exportModelToDbml(graph: SchemaModelGraph): string {
  const lines: string[] = [];
  lines.push('// Gerado pelo DataAudit — Modelagem ER / Star Schema');
  lines.push('');

  for (const tbl of graph.tables) {
    lines.push(`Table "${tbl.name}" {`);
    for (const col of tbl.columns) {
      const attrs: string[] = [];
      if (col.isPrimaryKey) attrs.push('pk');
      if (!col.isNullable && !col.isPrimaryKey) attrs.push('not null');
      if (col.isUnique && !col.isPrimaryKey) attrs.push('unique');
      const attrSuffix = attrs.length > 0 ? ` [${attrs.join(', ')}]` : '';
      lines.push(`  ${col.name} ${col.type}${attrSuffix}`);
    }
    lines.push('}');
    lines.push('');
  }

  if (graph.relationships.length > 0) {
    lines.push('// Relacionamentos');
    for (const rel of graph.relationships) {
      const op = rel.cardinality === '1:1' ? '-' : rel.cardinality === 'N:N' ? '<>' : '>';
      lines.push(`Ref: "${rel.fromTable}".${rel.fromColumn} ${op} "${rel.toTable}".${rel.toColumn}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
