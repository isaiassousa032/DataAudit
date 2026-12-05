# DataAudit CLI (`v0.4.0`)

Interface de linha de comando (**CLI**) local-first para auditoria, diagnóstico e validação determinística de dados sobre **DuckDB Nativo** (`@duckdb/node-api`), desenhada para **scripts, hooks de pré-commit e pipelines CI/CD**.

- **Zero duplicação de lógica:** reaproveita diretamente os 17 motores de [`src/core/audit/*`](../src/core/audit/index.ts), os exportadores LGPD-safe de [`src/core/exporters/*`](../src/core/exporters/auditReportExporter.ts), o motor nativo [`NativeDuckDBCore`](../electron/nativeDuckdbCore.ts) e o scanner de projetos dbt [`dbtFolderScanner.ts`](../electron/dbtFolderScanner.ts).
- **Metadata-Only por padrão (LGPD Safe):** saída no terminal, `--json` e `--md` nunca incluem amostras de linhas brutas nem valores PII, salvo opt-in explícito com `--include-samples`.
- **Rápida para CI:** `dbt` e `lint` estático executam em milissegundos sem inicializar DuckDB; `exceljs` só é carregado sob demanda ao abrir `.xlsx`.

---

## Instalação & Execução Local

Requisitos: **Node.js 20+** (testado em Node `v24.x`).

```bash
# Na raiz do repositório DataAudit:
npm install --legacy-peer-deps
npm run build:cli
```

### Executar via `npm run cli`
```bash
npm run cli -- --help
npm run cli -- xray tests/fixtures/generated/dirty_orders.parquet
```

### Instalar globalmente na máquina (`dataaudit` em qualquer pasta)
```bash
npm link
# Agora você pode rodar direto de qualquer diretório:
dataaudit --version
dataaudit xray ./meus_dados/vendas.parquet
```

---

## Formatos Suportados & Endereçamento

| Formato | Exemplo | Observações |
|---|---|---|
| **Parquet / Glob** | `orders.parquet` · `"vendas/2026_*.parquet"` | Leitura zero-copy (`VIEW` com `union_by_name = true`). Envolva globs entre aspas para evitar expansão prematura do shell. |
| **CSV / TSV** | `clientes.csv --delimiter ";" --all-varchar` | `--all-varchar` preserva zeros à esquerda (CPF, CNPJ, CEP, códigos). `.tsv` usa `\t` automaticamente. |
| **JSON / JSONL** | `events.jsonl` | `read_json_auto` nativo. |
| **Excel (`.xlsx`)** | `planilha.xlsx::Cadastros` ou `--sheet Cadastros` | Leitura 100% offline via `ExcelJS` (padrão: 1ª aba; erro exit `2` lista abas disponíveis). |
| **DuckDB (`.duckdb`)** | `warehouse.duckdb::fct_sales` ou `--table fct_sales` | Anexado em modo `READ_ONLY`. Se houver múltiplas tabelas sem `--table`, retorna exit `2` listando todas. |
| **Fontes auxiliares** | `--source dim_store=stores.parquet` | Repetível em `check` (para `relationships` / `singular_sql`) e `lint` (para validação runtime / `--join-audit`). |

---

## Opções Globais

Disponíveis em todos os comandos:

| Flag | Curta | Padrão | Descrição |
|---|---:|---|---|
| `--json` | — | `false` | Emite JSON estruturado (via `exportAuditReportToJson`) no `stdout` limpo |
| `--md`, `--markdown` | — | `false` | Emite relatório Markdown (via `exportAuditReportToMarkdown`) pronto para PRs/Slack |
| `--out <arquivo>` | `-o` | `stdout` | Grava a saída em arquivo (infere JSON/MD por extensão `.json`/`.md` se omitido) |
| `--include-samples` | — | `false` | **Opt-in** para liberar amostras de linhas brutas (`redactRowSamples: false`) |
| `--fail-on <nível>` | — | `fail` | Limiar para exit code `1`: `fail` \| `warn` \| `never` |
| `--timeout <ms>` | — | `30000` | Timeout por query DuckDB com interrupção nativa (`conn.interrupt()`) |
| `--memory-limit <mb>` | — | auto | Limite de RAM do DuckDB (MB) |
| `--threads <n>` | — | auto | Número de threads do DuckDB |
| `--no-color` | — | auto | Desativa cores ANSI (também respeita `NO_COLOR` e `stdout.isTTY`) |
| `--quiet` | `-q` | `false` | Suprime mensagens informativas no `stderr` |
| `--help` / `--version` | `-h` / `-V` | — | Ajuda geral/por comando ou versão da CLI |

---

## Comandos

### 1. `dataaudit xray <arquivo>` — Raio-X Automático
Orquestra Profiling, Colunas Degeneradas, Outliers (`IQR` / `P01–P99`), Higiene de Strings & Zeros à Esquerda, Auto-Descoberta de Grão (PK simples/composta) e Scanner PII/LGPD.

```bash
# Auditoria básica (Metadata-Only)
dataaudit xray dirty_orders.parquet

# Quality gate em CI (falha se Health Score < 80 ou se houver PII)
dataaudit xray fct_orders.parquet --min-score 80 --fail-on-pii --json --out xray.json

# Exportar contrato dbt (schema.yml + testes singulares) e VIEW mascarada PII
dataaudit xray dirty_orders.parquet --export-dbt ./dbt_out --export-masked-view ./masked.sql

# Tabela dentro de banco .duckdb ou aba de .xlsx
dataaudit xray warehouse.duckdb::fct_sales --full-scan
dataaudit xray financial_sheets.xlsx::Cadastros --all-varchar
```

Flags específicas: `--table`, `--sheet`, `--header-row`, `--delimiter`, `--no-header`, `--all-varchar`, `--full-scan`, `--min-score <0-100>`, `--fail-on-pii`, `--export-dbt <pasta>`, `--export-masked-view <arquivo.sql>`.

---

### 2. `dataaudit diff <origem> <destino>` — Schema Drift & Batch Diff
Executa análise de Schema Drift (`added`, `removed`, `type_widened`, `type_narrowed`, `type_incompatible`) + `A EXCEPT ALL B` / `B EXCEPT ALL A` + Diff por chave primária (*Inseridos / Removidos / Modificados*).

```bash
# Comparação completa com diff orientado por chave
dataaudit diff orders_batch_v1.parquet orders_batch_v2.parquet --key order_id

# Gate estrutural rápido (apenas Schema Drift, sem EXCEPT ALL)
dataaudit diff prod.parquet staging.parquet --schema-only --fail-on-drift breaking

# Comparar duas tabelas dentro do mesmo arquivo .duckdb
dataaudit diff warehouse.duckdb::stg_orders warehouse.duckdb::fct_orders --key order_id
```

Flags específicas: `-k, --key <col1,col2>`, `--schema-only`, `--no-normalize-types`, `--fail-on-drift <breaking|any|none>`, `--no-fail-on-data-diff`, `--table-a`, `--table-b`.

---

### 3. `dataaudit dbt [pasta]` — Auditoria Estática de Projeto dbt
Analisa projetos `dbt` locais (`dbt_project.yml`, `models/`, `snapshots/`, `seeds/`, `tests/`, `target/manifest.json`) com 8 regras determinísticas + SQL Linter — **sem Python, sem dbt-core e sem inicializar DuckDB**.

```bash
# Auditar projeto dbt na pasta atual
dataaudit dbt

# Gate em PR com relatório Markdown e geração de schema.yml faltante
dataaudit dbt ./analytics_dbt --min-score 85 --md --out dbt-audit.md --generate-schema-yml ./missing_schema.yml

# Avaliar com o projeto demo embutido
dataaudit dbt --demo
```

Flags específicas: `--min-score <0-100>`, `--layer <all|staging|intermediate|mart>`, `--generate-schema-yml <arquivo.yml>`, `--demo`.

---

### 4. `dataaudit temporal <arquivo>` — Completude Temporal & Freshness
Detecta lacunas consecutivas (*gaps*), datas futuras, datas sentinela (`1900-01-01`, `1970-01-01`, `9999-12-31`), anomalias de volume (mediana/IQR), *freshness lag* e cobertura por grupo.

```bash
dataaudit temporal daily_revenue_gaps.parquet --date-col event_date --group-by store_uf
dataaudit temporal events.parquet --granularity hour --max-lag-hours 24 --min-coverage 99
```

Flags específicas: `-d, --date-col <col>` (autodetectada se houver exatamente 1 coluna `DATE`/`TIMESTAMP`), `-g, --granularity <auto|hour|day|week|month>`, `--group-by <col>`, `--max-lag-hours <n>`, `--min-coverage <0-100>`.

---

### 5. `dataaudit scd2 <arquivo>` — Integridade SCD Tipo 2
Executa 6 checagens determinísticas via `LEAD`/`LAG` (sobreposições, múltiplos registros vigentes, intervalos invertidos, gaps históricos, `valid_from` nulo/duplicado e divergência de `is_current`).

```bash
# Com autoinferência das colunas padrão (customer_id, valid_from, valid_to, is_current)
dataaudit scd2 dim_customers_scd2.parquet

# Explicitando colunas, convenção fechada por dia e exportando os 3 testes singulares dbt
dataaudit scd2 dim_customers.parquet \
  --key customer_id \
  --valid-from dt_inicio \
  --valid-to dt_fim \
  --interval closed_day \
  --export-dbt-tests ./dbt_project
```

Flags específicas: `-k, --key <col1,col2>`, `--valid-from`, `--valid-to`, `--is-current`, `--interval <half_open|closed_day>`, `--open-end <both|null_only|sentinel_only>`, `--export-dbt-tests <pasta>`.

---

### 6. `dataaudit check <arquivo>` — Contratos de Data Quality
Valida regras `unique`, `not_null`, `accepted_values`, `relationships`, `range`, `cross_column` e `singular_sql` usando três modos combináveis:

1. **Arquivo de Contrato YAML/JSON nativo (`-c / --contract`):** validado pelo `AuditDqRuleSchema` (reutilizável em qualquer arquivo alvo; `id` e `targetTable` são preenchidos automaticamente).
2. **Arquivo `dbt schema.yml` (`version: 2`, `models: [...]`):** detectado automaticamente, traduzindo `unique`, `not_null`, `accepted_values` e `relationships` (use `--model <nome>` para arquivos multi-modelo).
3. **Auto-contrato (`--auto`) ou regras rápidas inline:** `--unique`, `--not-null`, `--assert`, `--range`.

```yaml
# Exemplo: contracts/orders.dq.yml
rules:
  - name: PK única
    ruleType: unique
    columnName: order_id
    severity: error

  - name: Status válidos
    ruleType: accepted_values
    columnName: status
    acceptedValues: [PAID, PENDING, CANCELLED]

  - name: Valor não-negativo
    ruleType: range
    columnName: amount
    minValue: 0

  - name: Entrega >= criação
    ruleType: cross_column
    assertionExpression: delivered_at >= created_at
    nullBehavior: ignore_nulls
```

```bash
# Contrato YAML/JSON ou dbt schema.yml
dataaudit check orders.parquet --contract contracts/orders.dq.yml
dataaudit check warehouse.duckdb::fct_sales --contract models/marts/schema.yml --model fct_sales

# Regras inline rápidas + tabela auxiliar para relationships
dataaudit check clean_orders.parquet \
  --unique order_id \
  --not-null order_id,amount \
  --assert "delivered_at >= created_at" \
  --range "amount:0:"

# Auto-contrato baseado no Raio-X + exportação dbt
dataaudit check orders.parquet --auto --export-dbt ./dbt_out
```

---

### 7. `dataaudit lint [arquivo.sql | -]` — SQL Linter & Explosão de JOINs
Executa o Linter de 6 Anti-Patterns SQL (`LEFT JOIN` sabotado no `WHERE`, `NOT IN` com `NULL`, divisão sem `NULLIF`, `AVG()` sobre razão, `ORDER BY`/`DISTINCT ON` não determinístico e `SELECT *`).

```bash
# Estático rápido (sem DuckDB) via arquivo, stdin ou --sql
dataaudit lint models/marts/fct_orders.sql --dbt-jinja
cat query.sql | dataaudit lint - --json

# Runtime DuckDB: comprova NULL real em NOT IN e detecta Fan-out / Chasm Trap
dataaudit lint query.sql \
  --source orders=orders.parquet \
  --source payments=payments.parquet \
  --join-audit
```

---

## Exit Codes & Integração CI/CD

| Exit Code | Significado | Quando ocorre |
|---:|---|---|
| **`0`** | **Aprovado** | Auditoria concluída sem violar o gate (`--fail-on` e thresholds configurados). |
| **`1`** | **Falha de Qualidade (Gate)** | Achados críticos (ou warnings com `--fail-on warn`), breaking drift, data diff, regra DQ reprovada ou threshold violado (`--min-score`, `--fail-on-pii`, `--max-lag-hours`, `--min-coverage`). |
| **`2`** | **Erro de Uso / Config** | Flag desconhecida, argumento posicional ausente/excedente, arquivo não encontrado, `.duckdb` multi-tabela sem `--table`, aba `.xlsx` inexistente ou contrato inválido. |
| **`3`** | **Erro de Execução / Motor** | Arquivo corrompido, erro SQL DuckDB, timeout (`--timeout`) ou falha de I/O ao gravar `--out`. |
| **`130`** | **Interrompido (`SIGINT`)** | Cancelamento via `Ctrl+C` (interrompe query ativa e limpa spill temporário). |

### Exemplo: Pipeline GitHub Actions

```yaml
- name: Quality Gate DataAudit (Metadata-Only)
  run: |
    npx dataaudit dbt ./analytics_dbt --min-score 85 --md --out reports/dbt.md
    npx dataaudit xray ./dist/fct_orders.parquet --min-score 80 --fail-on-pii --json --out reports/xray.json
    npx dataaudit diff ./baseline/fct_orders.parquet ./dist/fct_orders.parquet --key order_id --fail-on-drift breaking
    npx dataaudit check ./dist/fct_orders.parquet --contract ./contracts/fct_orders.dq.yml
```

### Pipe limpo para scripts (`jq` / PowerShell)

Em modo `--json` (sem `--out`), apenas o JSON válido vai para `stdout`; logs e erros vão exclusivamente para `stderr`:

```powershell
# PowerShell
$report = dataaudit xray tests/fixtures/generated/clean_orders.parquet --json | ConvertFrom-Json
$report.cli.exitCode
$report.tableReport.healthScore
```

```bash
# Bash + jq
dataaudit xray clean_orders.parquet --json | jq '{status: .cli.status, score: .tableReport.healthScore}'
```
