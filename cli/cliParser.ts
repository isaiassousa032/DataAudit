import { parseArgs, type ParseArgsConfig } from 'node:util';
import { CLI_VERSION, CliUsageError, type FailOnLevel } from './exitCodes';
import type { GlobalCliOptions } from './formatters/outputDispatcher';

export type CliCommandName =
  | 'xray'
  | 'diff'
  | 'dbt'
  | 'temporal'
  | 'scd2'
  | 'check'
  | 'lint';

export const VALID_COMMANDS: readonly CliCommandName[] = [
  'xray',
  'diff',
  'dbt',
  'temporal',
  'scd2',
  'check',
  'lint',
];

export interface ParsedCliInvocation {
  command: CliCommandName | null;
  positionals: string[];
  globalOpts: GlobalCliOptions;
  rawValues: Record<string, string | boolean | (string | boolean)[] | undefined>;
}

const SHARED_OPTIONS: NonNullable<ParseArgsConfig['options']> = {
  // Globais
  json: { type: 'boolean', default: false },
  md: { type: 'boolean', default: false },
  markdown: { type: 'boolean', default: false },
  out: { type: 'string', short: 'o' },
  'include-samples': { type: 'boolean', default: false },
  'fail-on': { type: 'string' },
  'no-color': { type: 'boolean', default: false },
  quiet: { type: 'boolean', short: 'q', default: false },
  timeout: { type: 'string' },
  'memory-limit': { type: 'string' },
  threads: { type: 'string' },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', short: 'V', default: false },

  // Ingestão de fontes
  table: { type: 'string' },
  'table-a': { type: 'string' },
  'table-b': { type: 'string' },
  sheet: { type: 'string' },
  'header-row': { type: 'string' },
  delimiter: { type: 'string' },
  'no-header': { type: 'boolean', default: false },
  'all-varchar': { type: 'boolean', default: false },
  source: { type: 'string', multiple: true },

  // xray
  'full-scan': { type: 'boolean', default: false },
  'min-score': { type: 'string' },
  'fail-on-pii': { type: 'boolean', default: false },
  'export-dbt': { type: 'string' },
  'export-masked-view': { type: 'string' },

  // diff
  key: { type: 'string', short: 'k' },
  'schema-only': { type: 'boolean', default: false },
  'no-normalize-types': { type: 'boolean', default: false },
  'fail-on-drift': { type: 'string' },
  'no-fail-on-data-diff': { type: 'boolean', default: false },

  // dbt
  layer: { type: 'string' },
  'generate-schema-yml': { type: 'string' },
  demo: { type: 'boolean', default: false },

  // temporal
  'date-col': { type: 'string', short: 'd' },
  granularity: { type: 'string', short: 'g' },
  'group-by': { type: 'string' },
  'max-lag-hours': { type: 'string' },
  'min-coverage': { type: 'string' },

  // scd2
  'valid-from': { type: 'string' },
  'valid-to': { type: 'string' },
  'is-current': { type: 'string' },
  interval: { type: 'string' },
  'open-end': { type: 'string' },
  'export-dbt-tests': { type: 'string' },

  // check
  contract: { type: 'string', short: 'c' },
  model: { type: 'string' },
  auto: { type: 'boolean', default: false },
  unique: { type: 'string', multiple: true },
  'not-null': { type: 'string', multiple: true },
  assert: { type: 'string', multiple: true },
  range: { type: 'string', multiple: true },

  // lint
  sql: { type: 'string' },
  'dbt-jinja': { type: 'boolean', default: false },
  'join-audit': { type: 'boolean', default: false },
};

export function parseNumberFlag(
  raw: unknown,
  flagName: string,
  bounds?: { min?: number; max?: number; integer?: boolean }
): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new CliUsageError(`Valor inválido para --${flagName}: "${String(raw)}" (esperado número).`);
  }
  if (bounds?.integer && !Number.isInteger(n)) {
    throw new CliUsageError(`Valor inválido para --${flagName}: "${String(raw)}" (esperado inteiro).`);
  }
  if (bounds?.min !== undefined && n < bounds.min) {
    throw new CliUsageError(`--${flagName} deve ser >= ${bounds.min} (recebido: ${n}).`);
  }
  if (bounds?.max !== undefined && n > bounds.max) {
    throw new CliUsageError(`--${flagName} deve ser <= ${bounds.max} (recebido: ${n}).`);
  }
  return n;
}

export function parseEnumFlag<T extends string>(
  raw: unknown,
  flagName: string,
  allowed: readonly T[],
  fallback: T
): T {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const val = String(raw).trim().toLowerCase() as T;
  if (!allowed.includes(val)) {
    throw new CliUsageError(
      `Valor inválido para --${flagName}: "${String(raw)}". Opções aceitas: ${allowed.join(' | ')}.`
    );
  }
  return val;
}

export function getStringFlag(
  values: ParsedCliInvocation['rawValues'],
  key: string
): string | undefined {
  const v = values[key];
  return typeof v === 'string' ? v : undefined;
}

export function getBoolFlag(
  values: ParsedCliInvocation['rawValues'],
  key: string
): boolean {
  return values[key] === true;
}

export function getStringListFlag(
  values: ParsedCliInvocation['rawValues'],
  key: string
): string[] {
  const v = values[key];
  if (Array.isArray(v)) {
    return v.filter((item): item is string => typeof item === 'string');
  }
  if (typeof v === 'string') return [v];
  return [];
}

/**
 * Valida a quantidade de argumentos posicionais evitando que argumentos extras
 * (como expansão de glob sem aspas no shell) sejam ignorados silenciosamente.
 */
export function assertPositionalCount(
  command: CliCommandName,
  positionals: string[],
  limits: { min: number; max: number; usageExample: string; globHint?: boolean }
): void {
  if (positionals.length < limits.min) {
    throw new CliUsageError(
      `Argumento obrigatório ausente para "${command}". Exemplo: ${limits.usageExample}`
    );
  }
  if (positionals.length > limits.max) {
    const extras = positionals.slice(limits.max).join(', ');
    const globNote = limits.globHint
      ? ' Se você usou um padrão glob (ex.: *.parquet), envolva o caminho entre aspas ("dados/*.parquet") para evitar expansão do shell.'
      : '';
    throw new CliUsageError(
      `Argumento(s) posicional(is) excedente(s) para "${command}": ${extras}.${globNote}`
    );
  }
}

export function parseCliArgs(argv: string[]): ParsedCliInvocation {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      options: SHARED_OPTIONS,
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CliUsageError(`Argumentos inválidos: ${message}. Use --help para ver a sintaxe.`);
  }

  const values = parsed.values as ParsedCliInvocation['rawValues'];
  const failOn = parseEnumFlag<FailOnLevel>(
    values['fail-on'],
    'fail-on',
    ['fail', 'warn', 'never'],
    'fail'
  );

  const timeoutMs =
    parseNumberFlag(values.timeout, 'timeout', { min: 1000, integer: true }) ?? 30_000;
  const memoryLimitMb = parseNumberFlag(values['memory-limit'], 'memory-limit', {
    min: 256,
    integer: true,
  });
  const threads = parseNumberFlag(values.threads, 'threads', { min: 1, integer: true });

  const globalOpts: GlobalCliOptions = {
    json: getBoolFlag(values, 'json'),
    md: getBoolFlag(values, 'md') || getBoolFlag(values, 'markdown'),
    out: getStringFlag(values, 'out'),
    includeSamples: getBoolFlag(values, 'include-samples'),
    failOn,
    noColor: getBoolFlag(values, 'no-color'),
    quiet: getBoolFlag(values, 'quiet'),
    timeoutMs,
    memoryLimitMb,
    threads,
    help: getBoolFlag(values, 'help'),
    version: getBoolFlag(values, 'version'),
  };

  if (parsed.positionals.length === 0) {
    return { command: null, positionals: [], globalOpts, rawValues: values };
  }

  const first = parsed.positionals[0].toLowerCase();
  if (!VALID_COMMANDS.includes(first as CliCommandName)) {
    throw new CliUsageError(
      `Comando desconhecido: "${parsed.positionals[0]}". Comandos disponíveis: ${VALID_COMMANDS.join(', ')}.`
    );
  }

  return {
    command: first as CliCommandName,
    positionals: parsed.positionals.slice(1),
    globalOpts,
    rawValues: values,
  };
}

export function renderGlobalHelp(): string {
  return `DataAudit CLI v${CLI_VERSION} — Auditoria determinística de dados sobre DuckDB (Metadata-Only por padrão)

USO:
  dataaudit <comando> [argumentos] [opções]

COMANDOS:
  xray <arquivo>              Raio-X automático (Profiling, Degeneradas, Outliers, Higiene, Grão/PK, PII/LGPD)
  diff <origem> <destino>     Schema Drift + Batch Diff (EXCEPT ALL & diff por chave primária)
  dbt [pasta]                 Auditoria estática de projeto dbt (8 regras + SQL Linter, sem dbt-core)
  temporal <arquivo>          Completude temporal, lacunas (gaps), freshness lag e anomalias de volume
  scd2 <arquivo>              Integridade SCD Tipo 2 (6 checagens LEAD/LAG + testes singulares dbt)
  check <arquivo>             Executa contrato de Data Quality (YAML/JSON, dbt schema.yml ou --auto)
  lint [arquivo.sql | -]      Linter de anti-patterns SQL (+ runtime NOT IN NULL e --join-audit)

OPÇÕES GLOBAIS:
  --json                      Saída JSON estruturada (via auditReportExporter, stdout limpo)
  --md, --markdown            Saída Markdown pronta para PRs/Docs/Slack
  -o, --out <arquivo>         Salva o relatório em arquivo (infere formato por .json/.md)
  --include-samples           Inclui amostras de linhas brutas (DESATIVADO por padrão — LGPD Safe)
  --fail-on <nível>           Gate de exit code 1: fail (padrão) | warn | never
  --timeout <ms>              Timeout por query DuckDB em ms (padrão: 30000)
  --memory-limit <mb>         Limite de memória DuckDB em MB
  --threads <n>               Número de threads DuckDB
  --no-color                  Desativa cores ANSI no terminal
  -q, --quiet                 Suprime mensagens auxiliares no stderr
  -h, --help                  Exibe ajuda (geral ou por comando: dataaudit <cmd> --help)
  -V, --version               Exibe versão da CLI

EXIT CODES:
  0   Aprovado dentro do gate (--fail-on)
  1   Falha de auditoria / qualidade de dados (quality gate violado)
  2   Erro de uso, flags inválidas, arquivo/tabela ausente ou contrato inválido
  3   Erro de execução do motor DuckDB, timeout ou erro de I/O
  130 Cancelado por sinal (SIGINT / Ctrl+C)

EXEMPLOS:
  dataaudit xray dirty_orders.parquet --fail-on-pii --min-score 80
  dataaudit xray warehouse.duckdb::fct_sales --json --out xray.json
  dataaudit diff orders_v1.parquet orders_v2.parquet --key order_id
  dataaudit dbt ./meu_projeto_dbt --min-score 85 --md
  dataaudit temporal daily_revenue.parquet --date-col event_date --group-by store_uf
  dataaudit scd2 dim_customers.parquet --key customer_id --valid-from valid_from --valid-to valid_to
  dataaudit check orders.parquet --contract contracts/orders.dq.yml
  dataaudit lint query.sql --source orders=orders.parquet --join-audit
`;
}

export function renderCommandHelp(command: CliCommandName): string {
  switch (command) {
    case 'xray':
      return `USO:
  dataaudit xray <arquivo> [opções]

DESCRIÇÃO:
  Executa o Raio-X Automático completo: Profiling, Colunas Degeneradas, Outliers (IQR/P01-P99),
  Higiene de Strings/Zeros à Esquerda, Auto-Descoberta de Grão (PK) e Scanner PII/LGPD.

OPÇÕES ESPECÍFICAS:
  --table <nome>                 Tabela alvo quando o arquivo for .duckdb (ou use arquivo.duckdb::tabela)
  --sheet <aba>                  Aba alvo quando o arquivo for .xlsx (ou use arquivo.xlsx::aba)
  --delimiter <char>             Delimitador CSV customizado (ex.: ";")
  --no-header                    CSV sem cabeçalho
  --all-varchar                  Lê CSV/XLSX como texto puro (preserva zeros à esquerda)
  --full-scan                    Força scan completo acima de 500k linhas (desativa amostragem 100k)
  --min-score <0-100>            Falha (exit 1) se Health Score < valor informado
  --fail-on-pii                  Falha (exit 1) se qualquer coluna PII/LGPD for detectada
  --export-dbt <pasta>           Exporta schema.yml + testes singulares sugeridos para a pasta
  --export-masked-view <arq.sql> Salva a SQL da VIEW mascarada sugerida pelo scanner PII
`;
    case 'diff':
      return `USO:
  dataaudit diff <origem> <destino> [opções]

DESCRIÇÃO:
  Compara duas tabelas/arquivos detectando Schema Drift (breaking vs non-breaking) e
  Batch Diff (A EXCEPT ALL B, B EXCEPT ALL A e Diff orientado por chave primária).

OPÇÕES ESPECÍFICAS:
  -k, --key <col1,col2>          Chave primária para diff por registro (Inseridos/Removidos/Modificados)
  --schema-only                  Executa apenas Schema Drift (pula EXCEPT ALL)
  --no-normalize-types           Não aplica CAST automático em colunas com drift de tipo
  --fail-on-drift <modo>         breaking (padrão) | any | none
  --no-fail-on-data-diff         Não falha (exit 1) por diferenças de linhas (apenas schema drift)
  --table-a <nome>               Tabela alvo da origem (.duckdb)
  --table-b <nome>               Tabela alvo do destino (.duckdb)
  --delimiter / --all-varchar    Opções aplicadas a arquivos CSV
`;
    case 'dbt':
      return `USO:
  dataaudit dbt [pasta_projeto] [opções]

DESCRIÇÃO:
  Audita estaticamente um projeto dbt local (dbt_project.yml, models/, snapshots/, seeds/,
  target/manifest.json) com 8 regras determinísticas + SQL Linter — sem Python nem dbt-core.

OPÇÕES ESPECÍFICAS:
  --min-score <0-100>            Falha (exit 1) se o score do projeto for inferior ao mínimo
  --layer <camada>               Filtra achados por camada: all (padrão) | staging | intermediate | mart
  --generate-schema-yml <arq>    Grava o schema.yml sugerido para modelos sem documentação
  --demo                         Executa sobre o projeto dbt demo embutido no DataAudit
`;
    case 'temporal':
      return `USO:
  dataaudit temporal <arquivo> [opções]

DESCRIÇÃO:
  Audita Completude Temporal: lacunas consecutivas (gaps), datas futuras/sentinelas/nulas,
  anomalias de volume (mediana/IQR), freshness lag e cobertura por grupo.

OPÇÕES ESPECÍFICAS:
  -d, --date-col <coluna>        Coluna de data/timestamp (autodetectada se houver exatamente 1)
  -g, --granularity <modo>       auto (padrão) | hour | day | week | month
  --group-by <coluna>            Calcula cobertura temporal segmentada por grupo
  --max-lag-hours <horas>        Gate SLA de freshness (falha se lag > horas)
  --min-coverage <0-100>         Gate mínimo de cobertura temporal em %
  --table / --sheet / --delimiter
`;
    case 'scd2':
      return `USO:
  dataaudit scd2 <arquivo> [opções]

DESCRIÇÃO:
  Executa 6 checagens determinísticas de integridade SCD Tipo 2 via LEAD/LAG (overlaps,
  múltiplos ativos, intervalos invertidos, gaps, valid_from nulo/duplicado e flag is_current).

OPÇÕES ESPECÍFICAS:
  -k, --key <col1,col2>          Coluna(s) de chave de negócio (autoinferida se omitida)
  --valid-from <coluna>          Coluna de início de vigência (autoinferida se omitida)
  --valid-to <coluna>            Coluna de fim de vigência (autoinferida se omitida)
  --is-current <coluna>          Coluna flag de registro vigente (opcional/autoinferida)
  --interval <modo>              half_open (padrão) | closed_day
  --open-end <modo>              both (padrão) | null_only | sentinel_only
  --export-dbt-tests <pasta>     Salva os 3 testes singulares dbt gerados na pasta alvo
  --table / --sheet / --delimiter
`;
    case 'check':
      return `USO:
  dataaudit check <arquivo> [opções]

DESCRIÇÃO:
  Executa uma suíte de Contrato de Data Quality (unique, not_null, accepted_values,
  relationships, range, cross_column e singular_sql) no DuckDB.

OPÇÕES ESPECÍFICAS:
  -c, --contract <arquivo>       Contrato YAML/JSON nativo DataAudit OU dbt schema.yml (version: 2)
  --model <nome>                 Nome do modelo quando --contract for um schema.yml multi-modelo
  --auto                         Sugere e executa regras automaticamente a partir do Raio-X
  --unique <col>                 Regra inline unique (repetível; aceita lista separada por vírgula)
  --not-null <col>               Regra inline not_null (repetível; aceita lista separada por vírgula)
  --assert "<expr_sql>"          Regra inline cross_column (repetível; ex.: "delivered_at >= created_at")
  --range "<col:min:max>"        Regra inline range (repetível; ex.: "amount:0:" ou "pct:0:100")
  --source <alias=arquivo>       Monta tabelas auxiliares para relationships/singular_sql (repetível)
  --export-dbt <pasta>           Exporta schema.yml + testes singulares a partir do contrato
  --table / --sheet / --delimiter / --all-varchar
`;
    case 'lint':
      return `USO:
  dataaudit lint [arquivo.sql | -] [opções]

DESCRIÇÃO:
  Executa o Linter de 6 Anti-Patterns SQL (estático sem DuckDB, ou com verificação runtime
  de NULL em NOT IN + Visualizador de Explosão de JOINs quando --source for informado).

OPÇÕES ESPECÍFICAS:
  --sql "<query>"                Informa a query SQL inline em vez de arquivo
  --dbt-jinja                    Sanitiza expressões Jinja dbt ({{ ref() }}, {{ source() }}) antes do lint
  --source <alias=arquivo>       Monta datasets locais no DuckDB para checks runtime (repetível)
  --join-audit                   Executa análise de explosão de JOINs (Fan-out / Chasm Trap; requer --source)
`;
  }
}
