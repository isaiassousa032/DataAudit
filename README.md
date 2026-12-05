# DataAudit

Ferramenta **Desktop local-first** (com **Fallback Web opcional** via interface `DataEngine` desacoplada) para **auditoria, diagnóstico e validação determinística de dados reais** sobre **DuckDB** — sem enviar nenhum dado corporativo para servidores externos.

> **Documentação online (GitHub Pages) & guias offline:** [Guia de Uso Online](https://isaiassousa032.github.io/DataAudit/) · [Arquitetura Online](https://isaiassousa032.github.io/DataAudit/architecture.html) · [Guia Local (`docs/index.html`)](./docs/index.html) · [Guia da CLI (`cli/README.md`)](./cli/README.md) · [Planejamento & Roadmap (`docs/PLANNING.md`)](./docs/PLANNING.md)

---

## Principais Recursos (v0.5.0 — Produtividade Diária, Multi-Tab & Projetos, Exportações SQL/HTML/PDF, Histórico de Saúde & IA Streaming)

- **Produtividade Diária & Fluxo de Trabalho (`v0.5.0`):**
  - **Exportação Direta do SQL Workbench:** exporte resultados de qualquer consulta SQL direto para **`.csv`** (RFC 4180 + BOM UTF-8), **`.xlsx`** (ExcelJS 100% offline com cabeçalho formatado e auto-filtro) ou **`.parquet`** (Zero-Copy `COPY (...) TO` no DuckDB Nativo e Wasm).
  - **Relatórios Autônomos em HTML & PDF (LGPD-Safe):** além de Markdown e JSON, gere relatórios de auditoria em **HTML autônomo** (com alternância Dark/Light e preview ao vivo) e **PDF A4** (via `webContents.printToPDF` nativo no Desktop), preservando o modo **Metadata-Only (0 linhas brutas / 0 PII)**.
  - **SQL Workbench Multi-Abas & Projetos/Workspaces Salvos:** abra múltiplas abas SQL persistidas no IndexedDB (Dexie v3) e salve/reabra **Projetos completos** (fontes locais com re-anexação automática no Desktop, abas SQL, contratos DQ e referências de conectores) ou compartilhe como `.dataaudit.json` (0 senhas/API keys).
  - **Histórico de Auditorias (Health Score ao longo do tempo):** cada Raio-X grava automaticamente um snapshot estrutural no Dexie v3, exibindo um **sparkline SVG** e deltas (`Δ Score`, `Δ Críticos`, `Δ Linhas`, alerta de mudança de schema) entre execuções.
  - **Streaming Token-a-Token & Botão "Perguntar à IA":** respostas do Assistente IA agora fazem streaming em tempo real em todos os 5 provedores (Ollama NDJSON + Gemini/OpenRouter/OpenAI/Anthropic SSE) com botão **Parar** (`AbortController`), e cada achado crítico em **Raio-X, JOINs/Linter, Temporal/SCD2, ER/Star e Projetos `dbt`** possui um botão **"Perguntar à IA"** em 1 clique.
  - **GitHub Pages Automático:** workflow [`.github/workflows/pages.yml`](./.github/workflows/pages.yml) publica `docs/index.html` e `docs/architecture.html` automaticamente em `https://isaiassousa032.github.io/DataAudit/` a cada push na `main`.

- **DataAudit CLI (`v0.4.0` — Scripts, Pre-commit & CI/CD):**
  - Reaproveita diretamente os motores de `src/core/audit/*`, os exportadores LGPD-safe (`src/core/exporters/*`) e `NativeDuckDBCore` sem duplicar regras.
  - Comandos prontos para terminal e automação: `xray`, `diff`, `dbt` (estático sem DuckDB), `temporal`, `scd2`, `check` (YAML/JSON nativo, `dbt schema.yml`, `--auto` ou regras inline) e `lint` (SQL Linter + `--join-audit` runtime).
  - Suporte nativo a `.parquet`/globs, `.csv`/`.tsv`, `.json`/`.jsonl`, `.xlsx::aba` e `.duckdb::tabela`, saída formatada no terminal ou `--json`/`--md`/`--out` em modo **Metadata-Only (LGPD Safe)** por padrão (opt-in `--include-samples`) e exit codes determinísticos (`0` pass, `1` audit fail, `2` uso/config, `3` runtime/timeout, `130` `SIGINT`).

- **Interface Precision Studio (Dark & Light Mode):**
  - Alternância instantânea entre tema Escuro e Claro sincronizada com o Monaco Editor e os grafos React Flow, barra lateral recolhível (`Ctrl+B`), Command Palette global (`Ctrl+K`), barra de status IDE, Drawer acoplável de IA (`Ctrl+Shift+A`) e atalhos `Alt+1..9` / `Ctrl+,`.
- **Ingestão Local Multi-Formato (Zero-Copy no Desktop):**
  - `.parquet` (incluindo múltiplos arquivos e padrões glob como `C:\dados\vendas_2026\*.parquet`), `.csv`/`.tsv` (delimitador + modo `all_varchar` para preservar zeros à esquerda), `.json`/`.jsonl`, `.xlsx` multi-abas 100% offline (`exceljs`) e `.duckdb` (`ATTACH READ_ONLY` instantâneo no Desktop).
- **SQL Workbench Completo (Multi-Abas & Exportação Direta):**
  - Monaco Editor 100% offline com autocomplete dinâmico do schema carregado, **múltiplas abas SQL** persistidas no Dexie v3 (renomeação por duplo clique, resultados por aba), `ResultGrid` virtualizado, exportação direta para **`.csv` / `.xlsx` / `.parquet`**, cancelamento nativo (`conn.interrupt()`) sem travar a UI e histórico local no IndexedDB.
- **Raio-X Automático por Tabela (1-Click Audit + Histórico de Saúde):**
  - **Histórico de Auditorias (Sparkline & Deltas):** acompanha a evolução do *Health Score*, críticos, volume de linhas e hash de schema entre execuções da mesma tabela, além de atalhos diretos **HTML / PDF** e **Perguntar à IA** em cada diagnóstico priorizado.
  - **Profiling, Colunas Degeneradas & Outliers:** `SUMMARIZE` + exatos, detecção de colunas 100% nulas, constantes e com alta concentração/sentinelas, cercas Tukey (`1.5×IQR`), `P01`/`P50`/`P99`, valores negativos, Top 8 e histogramas numéricos.
  - **Higiene de Strings & Zeros à Esquerda:** nulos disfarçados (`""`, `"N/A"`, `"null"`, `"-"`, etc.), espaços sobrando/duplos, drift de caixa e acentuação (`strip_accents`), e alerta de perda de zeros à esquerda (CPF, CNPJ, CEP e códigos).
  - **Auto-Descoberta de Grão & Unicidade:** detecta PKs simples e compostas (2–3 colunas) com garantia de minimalidade, sinaliza quase-PKs e exibe as linhas conflitantes exatas no validador manual.
  - **Scanner Automático PII / LGPD:** detecção por heurística de nome + regex DuckDB (CPF, CNPJ, e-mail, telefone BR, CEP, cartão, IP, nome e data de nascimento), gerador automático de `VIEW` mascarada (`sha256`/regex/generalização) e auditor anti-vazamento em runtime.
- **Auditoria de Queries (`JOINs & SQL Linter`):**
  - **Visualizador de Explosão de JOINs:** cascata linha a linha detectando *Fan-out* e *Chasm Trap* (suportando CTEs `WITH ...`) com amostra das chaves duplicadas na tabela da direita.
  - **Linter de 6 Anti-Patterns SQL:** `LEFT JOIN` sabotado no `WHERE`, `NOT IN (SELECT ...)` com **verificação runtime de NULLs no DuckDB**, divisão sem `NULLIF`, `AVG()` sobre agregados/razões, `DISTINCT ON`/`ORDER BY` não determinístico e `SELECT *`.
- **Contratos DQ + Cross-Column & Exportações para Trabalho:**
  - Construtor de contratos (`unique`, `not_null`, `accepted_values`, `relationships`, `range`, **`cross_column`** com `ignore_nulls` vs `fail_on_null`, e `singular_sql`) com sugestão automática em 1 clique a partir do Raio-X e persistência local.
  - Exportação direta para **`dbt schema.yml`** (`version: 2`, `data_tests:`, tags `meta.pii` + testes singulares `tests/assert_*.sql`) e **Relatório de Auditoria em Markdown / JSON / HTML autônomo / PDF** com modo **Metadata-Only (LGPD Safe)** ativado por padrão (0 linhas brutas/PII no texto exportado).
- **Diff & Reconciliação de Camadas (v0.2.0):**
  - **Schema Drift:** comparação estrutural entre tabelas/batches classificando mudanças em `added`, `removed`, `type_widened`, `type_narrowed` e `type_incompatible` com severidade breaking.
  - **Batch Diff (`EXCEPT ALL` & Chave):** contagem simétrica rápida (`A EXCEPT ALL B` / `B EXCEPT ALL A`) + diff por chave primária (*Inseridas / Removidas / Modificadas Antes → Depois*) com ranking das colunas mais alteradas.
  - **Reconciliação Bronze → Silver → Gold:** cadeia multi-estágio validando deltas de volume e métricas financeiras (`SUM`, `AVG`, `COUNT DISTINCT`) com tolerância configurável.
- **Completude Temporal & Integridade SCD Tipo 2 (v0.2.0):**
  - **Completude Temporal:** detecção de buracos consecutivos em séries diárias/mensais/horárias, anomalias de volume via mediana/IQR, datas futuras/sentinela (`1900-01-01`, `9999-12-31`), freshness lag e cobertura por grupo.
  - **Integridade SCD Tipo 2:** 6 validações via `LEAD`/`LAG` (intervalos invertidos, sobreposição, buracos históricos, múltiplos registros ativos, ausência de ativo, flag `is_current` inconsistente), mini-timeline de entidades quebradas e exportação de 3 testes singulares dbt.
- **Modelagem ER / Star Schema (v0.2.0):**
  - **Diagrama Interativo (`@xyflow/react` + `@dagrejs/dagre`):** extração automática da sessão DuckDB + parsers pure-TS de **SQL DDL** e **DBML**, classificação de papéis (`FACT`/`DIM`/`STG`/`BRG`) e auto-layout LR/TB.
  - **Linter Dimensional (10 Regras) + Validação FK Runtime:** detecta PK ausente, `Fact → Fact`, Snowflake profundo (`≥ 3` saltos), Chasm Trap estrutural, tabelas órfãs, tipo divergente na FK, fato monolítica, PII em fato, drift de nomenclatura e ciclos/duplicatas; executa `LEFT ANTI JOIN` real no DuckDB marcando arestas quebradas com SQL de investigação e engenharia reversa para `.dbml`.
- **Leitor Local de Projetos `dbt` (`Alt+9` — v0.3.0):**
  - Lê pastas `dbt` locais direto do disco (`dbt_project.yml`, `models/**/*.sql`, `models/**/*.yml`, `seeds/`, `tests/`) sem precisar instalar Python/dbt-core, resolvendo `{{ ref() }}` e `{{ source() }}` em um **DAG interativo (`@xyflow/react`)** com destaque de linhagem *upstream/downstream*.
  - **Auditoria Estática de 8 Regras + SQL Linter:** detecta modelos órfãos, referências quebradas, `SELECT *`, `ref()` dentro de `staging`, ausência de `schema.yml`, falta de testes `unique`/`not_null` em chaves primárias, ciclos no DAG e SQL anti-patterns, gerando `schema.yml` faltante em 1 clique.
- **Conectores Externos `READ-ONLY` & Cofre Criptografado (`Alt+1` — v0.3.0):**
  - **Tier 1 (Nativo DuckDB):** `SQLite`, `PostgreSQL`, `MySQL`, `Amazon S3 / R2 / MinIO`, `Google Cloud Storage` e `HTTPS/HTTP` (Parquet/CSV/JSON) anexados em modo somente leitura (`READ_ONLY`) direto na sessão DuckDB.
  - **Tier 2 (Cloud Warehouses — Desktop):** adaptadores leves para **SQL Server (`tedious`)**, **Google BigQuery (REST API v2 + JWT RS256)** e **Snowflake (SQL REST API v2)** com guarda `assertReadOnlySql()` bloqueando qualquer DML/DDL.
  - **Cofre Criptografado (`electron.safeStorage`):** senhas, tokens e Service Accounts ficam cifrados via **Windows DPAPI** fora do Renderer — zero credenciais em texto puro ou `localStorage`.
- **Assistente IA *Strict Privacy* (`Ctrl+Shift+A` — Streaming & 1-Click em Achados):**
  - Nasce em modo **`Offline Only`** (0 tráfego de rede). O usuário pode ativar **Ollama Local (`127.0.0.1` loopback-only)** ou **Cloud BYOK** (**Google Gemini**, **OpenRouter**, **OpenAI / Compatível** e **Anthropic Claude**) com chaves cifradas no cofre `safeStorage`.
  - **Hard Privacy Firewall (`Metadata-Only`) + Streaming Token-a-Token + Payload Inspector:** remove obrigatoriamente `sampleRows`, exemplos de higiene, amostras de erro e min/max de strings/PII antes de qualquer requisição, exibe o JSON exato em tempo real no Drawer (`0 linhas brutas`), faz **streaming token-a-token** com botão **Parar**, renderiza **Markdown** (com alternância `Markdown / Texto`), é acionável via **"Perguntar à IA"** em qualquer achado crítico e permite abrir SQL sugerido em 1 clique no Workbench ou no Auditor de JOINs.

---

## Desktop vs. Fallback Web

| Capacidade | **Desktop (Electron + `@duckdb/node-api`)** | **Web Fallback (`@duckdb/duckdb-wasm`)** |
|---|---|---|
| Execução 100% local / Offline Only | Sim | Sim |
| Leitura direta do SSD (Zero-Copy `VIEW`, multi-GB) | Sim (com *disk spilling* fora da RAM) | Memória da aba (recomendado até ~300 MB) |
| Padrões glob (`vendas/*.parquet`) | Sim | Não |
| Anexar bancos `.duckdb` (`ATTACH READ_ONLY`) | Sim | Não |
| Conectores Externos (`Postgres`, `MySQL`, `S3`, `MSSQL`, `BigQuery`, `Snowflake`) | Sim (Cofre `safeStorage` DPAPI) | Somente `HTTPS/HTTP` público |
| Assistente IA (`Ollama Local` + `Gemini`/`OpenAI`/`Anthropic` `Metadata-Only`) | Sim (Proxy IPC + `safeStorage`) | Sessão volátil (sem salvar chaves) |
| Cancelamento nativo (`conn.interrupt()`) | Sim (`utilityProcess` isolado) | Respawn limpo do Web Worker |
| Uso em notebooks corporativos sem permissão de `.exe` | Depende de liberação de TI | **Sim (zero instalação)** |

---

## Download & Instalação (GitHub Releases)

Acesse a aba **[Releases](https://github.com/isaiassousa032/DataAudit/releases)** do repositório para baixar a versão mais recente:

1. **Instalador Windows (`DataAudit-Setup-x.y.z-x64.exe`):** instalador NSIS tradicional (cria atalho na Área de Trabalho e Menu Iniciar, permite escolher pasta).
2. **Executável Portátil (`DataAudit-Portable-x.y.z-x64.exe`):** executável único sem instalação.
3. **Web Fallback (`DataAudit-WebFallback-x.y.z.zip`):** pasta estática pronta para servir localmente ou em intranet (`npx serve` / `vite preview`).
4. **Integridade (`SHA256SUMS.txt`):** confira o hash antes de executar no PowerShell:
   ```powershell
   Get-FileHash .\DataAudit-Portable-0.5.0-x64.exe -Algorithm SHA256
   ```

> **Nota transparente sobre o Windows SmartScreen:** por ser um projeto open-source distribuído sem certificado comercial EV Code Signing, o Windows Defender SmartScreen pode mostrar o alerta *"O Windows protegeu o computador"* na primeira execução. Clique em **Mais informações → Executar assim mesmo** (ou valide o hash em `SHA256SUMS.txt` ou utilize a versão **Web Fallback**).

---

## Política de Privacidade

Na v0.5.0, o DataAudit preserva a postura **Local-First & Strict Privacy** no Desktop, na CLI e no Fallback Web:
- **Padrão de fábrica `Offline Only`:** zero telemetria, zero backend próprio, zero upload automático de arquivos.
- **Assistente IA opcional (`Ollama Local` ou `Cloud BYOK Metadata-Only`):** bloqueado por padrão; quando habilitado pelo usuário, passa por um **Hard Privacy Firewall** que remove linhas brutas, exemplos de strings e valores de colunas PII (auditável no **Payload Inspector JSON** antes de cada envio).
- **Cofre Criptografado (`electron.safeStorage`):** credenciais de conectores externos e API keys de IA são criptografadas pelo SO (Windows DPAPI) e nunca são gravadas no `localStorage` nem exportadas em arquivos `.dataaudit.json` de Projetos.
- **Relatórios LGPD-Safe:** exportações Markdown, JSON, HTML autônomo e PDF ativam automaticamente o modo **Ocultar amostras de linhas (Metadata-Only · LGPD Safe)** quando há PII detectado.

---

## Desenvolvimento Local & Scripts

Requisitos: **Node.js 20+** (testado em `Node v24.x` / `npm 11.x`).

```bash
# Instalar dependências (sincroniza automaticamente os bundles DuckDB-Wasm em public/duckdb/)
npm install --legacy-peer-deps

# Rodar em modo Desktop (Electron + DuckDB Nativo)
npm run dev:desktop

# Rodar em modo Fallback Web (DuckDB-Wasm em http://127.0.0.1:5185)
npm run dev:web

# Gerar fixtures multi-formato e executar typecheck + suíte Vitest (contra @duckdb/node-api real)
npm run generate:fixtures
npm run typecheck
npm test

# Builds de produção e empacotamento
npm run build:cli       # Gera dist-cli/dataaudit.cjs (binário CLI "dataaudit")
npm run cli -- --help   # Executa a CLI localmente
npm run build:web       # Gera dist-web/ (Web Fallback)
npm run build:electron  # Gera dist-electron/ + dist-renderer/
npm run dist:win:dir    # Smoke build desempacotado em release/win-unpacked/
npm run dist:win        # Gera instalador NSIS + Portable .exe em release/
npm run checksums:release
```

### Exemplos rápidos da CLI (`dataaudit`)

```bash
# Raio-X automático (Metadata-Only por padrão, gate de PII e score mínimo)
npx dataaudit xray dirty_orders.parquet --fail-on-pii --min-score 80
npx dataaudit xray warehouse.duckdb::fct_sales --json --out xray.json

# Schema Drift + Batch Diff por chave
npx dataaudit diff orders_v1.parquet orders_v2.parquet --key order_id

# Auditoria estática de projeto dbt (sem Python/dbt-core)
npx dataaudit dbt ./analytics_dbt --min-score 85 --md --out dbt-audit.md

# Completude Temporal & Integridade SCD Tipo 2
npx dataaudit temporal daily_revenue.parquet --date-col event_date --group-by store_uf
npx dataaudit scd2 dim_customers_scd2.parquet --key customer_id --valid-from valid_from --valid-to valid_to

# Contratos de Data Quality (YAML/JSON, dbt schema.yml ou flags inline) e SQL Linter
npx dataaudit check orders.parquet --contract contracts/orders.dq.yml
npx dataaudit lint query.sql --source orders=orders.parquet --join-audit
```

### Publicando uma nova Release no GitHub
O workflow [`.github/workflows/release.yml`](./.github/workflows/release.yml) gera, testa (`DataAudit.exe --smoke-test`), calcula `SHA256SUMS.txt` e publica automaticamente os binários Windows + Web Fallback ao enviar uma tag `v*` (ex.: `git tag v0.5.0 && git push origin v0.5.0`) ou via execução manual em **Actions → Release → Run workflow**. Já [`.github/workflows/pages.yml`](./.github/workflows/pages.yml) publica automaticamente `docs/` no GitHub Pages.

---

## Histórico de Versões (Entregues)

- **`v0.1.0` — Audit Core & Precision Studio:** Ingestão multi-formato, SQL Workbench, Raio-X, JOINs/SQL Linter, Contratos DQ + dbt, empacotamento Windows + Web Fallback.
- **`v0.2.0` — Pipelines, Temporal & ER/Star:** Schema Drift, Batch Diff (`EXCEPT ALL`/Chave), Reconciliação Bronze→Silver→Gold, Completude Temporal, SCD Tipo 2 e Modelagem ER/Star (`@xyflow/react`).
- **`v0.3.0` — Projetos dbt, Conectores READ-ONLY & IA Strict Privacy:** Leitor de pastas `dbt` locais (DAG + 8 regras), conectores externos `READ-ONLY` com cofre `safeStorage` (Tier 1 DuckDB + SQL Server/BigQuery/Snowflake) e Assistente IA `Metadata-Only` (Ollama Local + Gemini/OpenAI/Anthropic) com Payload Inspector.
- **`v0.4.0` — DataAudit CLI para Scripts & CI/CD:** CLI nativa sobre `NativeDuckDBCore` e `src/core/audit/*` (`xray`, `diff`, `dbt`, `temporal`, `scd2`, `check`, `lint`), suporte `.duckdb::tabela`/`.xlsx::aba`, saída terminal + `--json`/`--md` (`Metadata-Only` por padrão) e exit codes para CI/CD.
- **`v0.5.0` — Produtividade Diária, Exportações, Projetos, Histórico & IA Streaming:** Exportação SQL direta (`.csv`/`.xlsx`/`.parquet`), Relatórios autônomos em HTML & PDF (LGPD-Safe), SQL Workbench multi-abas, Projetos/Workspaces salvos (`.dataaudit.json`), Histórico de Health Score no Raio-X (Dexie v3 + sparkline), streaming token-a-token nos 5 provedores de IA + botão **"Perguntar à IA"** em todos os achados críticos e GitHub Pages automático.
