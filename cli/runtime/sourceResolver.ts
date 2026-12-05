import fs from 'node:fs';
import path from 'node:path';
import type {
  DataEngine,
  RegisteredDataSource,
  SupportedSourceFormat,
} from '@/core/engine/types';
import { detectFormatFromPath, sanitizeTableAlias } from '@/core/engine/valueSerializer';
import { CliUsageError } from '../exitCodes';

export interface SourceIngestCliOptions {
  alias?: string;
  table?: string;
  sheet?: string;
  headerRow?: number;
  delimiter?: string;
  header?: boolean;
  allVarchar?: boolean;
  format?: SupportedSourceFormat;
}

export interface ResolvedCliSource {
  tableName: string;
  displayLabel: string;
  registered: RegisteredDataSource;
  resolvedPath: string;
}

/**
 * Divide `caminho::subalvo` preservando letras de unidade no Windows (`C:\dados\wh.duckdb::fct_sales`).
 */
export function splitInlineSubTarget(rawSpec: string): {
  fileSpec: string;
  subTarget?: string;
} {
  const idx = rawSpec.indexOf('::');
  if (idx === -1) {
    return { fileSpec: rawSpec.trim() };
  }
  const fileSpec = rawSpec.slice(0, idx).trim();
  const subTarget = rawSpec.slice(idx + 2).trim() || undefined;
  return { fileSpec, subTarget };
}

function isGlobPattern(fileSpec: string): boolean {
  return /[*?[\]]/.test(fileSpec);
}

function resolveDuckdbTargetTable(
  meta: RegisteredDataSource,
  requestedTable?: string
): string {
  const available = meta.attachedTables ?? [];
  if (available.length === 0) {
    throw new CliUsageError(
      `O arquivo DuckDB "${meta.originLabel}" não possui tabelas ou views visíveis.`
    );
  }

  if (!requestedTable) {
    if (available.length === 1) {
      return available[0];
    }
    const preview = available.slice(0, 15).map((t) => `  - ${t}`).join('\n');
    const more = available.length > 15 ? `\n  ... (+${available.length - 15} tabela(s))` : '';
    throw new CliUsageError(
      `O arquivo DuckDB "${meta.originLabel}" contém ${available.length} tabelas. Informe qual tabela auditar usando --table <nome> ou a sintaxe "${meta.originLabel}::<tabela>":\n${preview}${more}`
    );
  }

  const req = requestedTable.trim();
  const reqLower = req.toLowerCase();
  const aliasPrefix = `${meta.alias}.`.toLowerCase();

  // 1) Match exato completo (ex.: wh.fct_sales ou wh.analytics.fct_sales)
  const exact = available.find((t) => t.toLowerCase() === reqLower);
  if (exact) return exact;

  // 2) Match com prefixo do catálogo anexado (ex.: fct_sales -> wh.fct_sales ou main.fct_sales -> wh.main.fct_sales)
  const withCatalog = available.find(
    (t) => t.toLowerCase() === `${aliasPrefix}${reqLower}`
  );
  if (withCatalog) return withCatalog;

  // 3) Match por nome curto (último segmento após ponto)
  const shortMatches = available.filter((t) => {
    const last = t.split('.').pop()?.toLowerCase();
    return last === reqLower;
  });
  if (shortMatches.length === 1) {
    return shortMatches[0];
  }
  if (shortMatches.length > 1) {
    throw new CliUsageError(
      `Tabela "${req}" é ambígua no banco "${meta.originLabel}". Especifique o nome qualificado:\n${shortMatches.map((t) => `  - ${t}`).join('\n')}`
    );
  }

  throw new CliUsageError(
    `Tabela "${req}" não encontrada em "${meta.originLabel}". Tabelas disponíveis:\n${available.slice(0, 15).map((t) => `  - ${t}`).join('\n')}`
  );
}

/**
 * Registra uma fonte de dados local no `DataEngine` suportando `.parquet`/globs, `.csv`/`.tsv`,
 * `.json`/`.jsonl`, `.xlsx::aba` e `.duckdb::tabela`.
 */
export async function resolveAndRegisterSource(
  engine: DataEngine,
  rawSpec: string,
  options: SourceIngestCliOptions = {}
): Promise<ResolvedCliSource> {
  if (!rawSpec || !rawSpec.trim()) {
    throw new CliUsageError('Informe o caminho do arquivo de dados de entrada.');
  }

  const { fileSpec, subTarget } = splitInlineSubTarget(rawSpec);
  const glob = isGlobPattern(fileSpec);
  const resolvedPath = glob ? path.resolve(fileSpec) : path.resolve(fileSpec);

  if (!glob && !fs.existsSync(resolvedPath)) {
    throw new CliUsageError(`Arquivo não encontrado: ${resolvedPath}`);
  }
  if (!glob) {
    const stat = fs.statSync(resolvedPath);
    if (stat.isDirectory()) {
      throw new CliUsageError(
        `"${resolvedPath}" é um diretório. Informe um arquivo (.parquet, .csv, .json, .xlsx, .duckdb) ou um padrão glob (ex.: "${path.join(fileSpec, '*.parquet')}").`
      );
    }
  }

  const format = options.format ?? detectFormatFromPath(fileSpec);
  if (!format) {
    throw new CliUsageError(
      `Formato não reconhecido para "${fileSpec}". Extensões suportadas: .parquet, .csv, .tsv, .json, .jsonl, .xlsx, .duckdb.`
    );
  }

  if (format === 'xlsx') {
    const requestedSheet = options.sheet ?? subTarget;
    if (requestedSheet) {
      const sheets = await engine.listXlsxSheets({ filePath: resolvedPath });
      if (!sheets.includes(requestedSheet)) {
        throw new CliUsageError(
          `Aba "${requestedSheet}" não encontrada em "${path.basename(resolvedPath)}". Abas disponíveis: ${sheets.join(', ')}.`
        );
      }
    }

    const registered = await engine.registerSource({
      alias: options.alias,
      format: 'xlsx',
      filePaths: [resolvedPath],
      xlsxOptions: {
        sheetName: requestedSheet,
        headerRow: options.headerRow ?? 1,
        allVarchar: options.allVarchar ?? false,
      },
    });

    return {
      tableName: registered.alias,
      displayLabel: `${path.basename(resolvedPath)} [${registered.sheetName ?? 'Sheet1'}]`,
      registered,
      resolvedPath,
    };
  }

  if (format === 'duckdb') {
    const requestedTable = options.table ?? subTarget;
    const registered = await engine.registerSource({
      alias: options.alias,
      format: 'duckdb',
      filePaths: [resolvedPath],
      duckdbOptions: { readOnly: true },
    });

    const tableName = resolveDuckdbTargetTable(registered, requestedTable);
    return {
      tableName,
      displayLabel: `${path.basename(resolvedPath)}::${tableName}`,
      registered,
      resolvedPath,
    };
  }

  if (format === 'csv') {
    const isTsv = /\.tsv$/i.test(fileSpec);
    const registered = await engine.registerSource({
      alias: options.alias,
      format: 'csv',
      filePaths: [resolvedPath],
      csvOptions: {
        delimiter: options.delimiter ?? (isTsv ? '\t' : undefined),
        header: options.header,
        allVarchar: options.allVarchar,
      },
    });

    return {
      tableName: registered.alias,
      displayLabel: glob ? fileSpec : path.basename(resolvedPath),
      registered,
      resolvedPath,
    };
  }

  const registered = await engine.registerSource({
    alias: options.alias,
    format,
    filePaths: [resolvedPath],
  });

  return {
    tableName: registered.alias,
    displayLabel: glob ? fileSpec : path.basename(resolvedPath),
    registered,
    resolvedPath,
  };
}

/**
 * Parseia `--source alias=caminho` ou `--source caminho` para montar tabelas auxiliares
 * (usadas em regras `relationships`, `singular_sql` ou validação runtime de SQL/JOINs).
 */
export function parseCompanionSourceSpec(raw: string): {
  alias?: string;
  spec: string;
} {
  const eqIdx = raw.indexOf('=');
  if (eqIdx > 0) {
    const maybeAlias = raw.slice(0, eqIdx).trim();
    const rest = raw.slice(eqIdx + 1).trim();
    // Garante que não é apenas um caminho estranho sem alias válido
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(maybeAlias) && rest.length > 0) {
      return { alias: sanitizeTableAlias(maybeAlias), spec: rest };
    }
  }
  return { spec: raw.trim() };
}
