# DataAudit — Plano de Arquitetura Técnica & Roadmap (`v0.1` → `v0.2` → `v0.3` → `v0.4` → `v0.5`)

> **Status:** `v0.1.0` (MVP Audit Core + Precision Studio UI), **Fase 2 (`v0.2.0` — Diff/Reconciliação, Temporal/SCD2 e Modelagem ER/Star)**, **Fase 3 (`v0.3.0` — Projetos dbt Locais, Conectores Externos `READ-ONLY` e Assistente IA Strict Privacy)**, **Fase 4 (`v0.4.0` — DataAudit CLI para Scripts & CI/CD)** e **Fase 5 (`v0.5.0` — Produtividade Diária: Exportações SQL/HTML/PDF, Multi-Tab Workbench, Projetos/Workspaces, Histórico de Auditorias, IA Streaming + "Perguntar à IA" & GitHub Pages)** implementados.  
> **Documento de referência oficial** do repositório `DataAudit` (`github.com/isaiassousa032/DataAudit`).  
> **Inspiração & Reuso:** Motores determinísticos adaptados e desacoplados do DataDojo, sem acoplamento de repositório nem gabaritos educacionais.

---

## Decisões Arquiteturais Aprovadas

1. **Stack Desktop:** **Electron + `@duckdb/node-api`** (100% TypeScript, binários N-API pré-compilados sem toolchain Rust/C++, isolamento em `utilityProcess`).
2. **Nome Oficial:** **`DataAudit`**.
3. **Escopo do MVP (v0.1 — Audit Core):** Ingestão multi-formato (`.parquet`, `.csv`, `.json`/`.jsonl`, `.xlsx`, `.duckdb`) + SQL Workbench + Raio-X Automático por Tabela (Profiling/Outliers/Degeneradas, Higiene de Strings/Zeros à Esquerda, Auto-Descoberta de Grão, Scanner PII/LGPD + View Mascarada) + Visualizador de Explosão de JOINs + Linter de Anti-Patterns SQL + Contratos DQ (incl. Cross-Column) exportáveis para `schema.yml` (dbt) e Relatório Markdown/JSON.
4. **Build & Fallback Web na v0.1:** Instalador **Windows NSIS + `.exe` portátil** automatizados via **GitHub Releases** + **Fallback Web (DuckDB-Wasm)** pronto desde a v0.1.
5. **Cadência Incremental:** Implementação por etapas (Fase 0 → Fase 1A → Fase 1B → Fase 1C), parando ao final de cada fase para validação local.
6. **Ambiente & Idioma:** **`npm`** (`Node v24.15.0` / `npm 11.12.1`), UI e relatórios em **Português (pt-BR)** mantendo termos técnicos de mercado em inglês (*Grain*, *Fan-out*, *Chasm Trap*, *Outliers*, *PII*, *Cross-Column*, *Schema Drift*, *SCD Type 2*).
7. **Leitura offline de `.xlsx`:** **`exceljs`** para listagem de abas e leitura 100% offline tanto no Desktop quanto no fallback Web.

---

## 1. Visão Geral & Princípios Arquiteturais

O **DataAudit** é uma ferramenta **Desktop local-first** (com **fallback Web opcional** via interface `DataEngine` desacoplada) para **auditoria, diagnóstico e validação determinística de dados reais** em trabalho corporativo e projetos pessoais.

### Princípios Arquiteturais
- **Motor Analítico Desacoplado (`DataEngine`):** Nenhum componente de UI nem motor de auditoria (`src/core/audit/*`) importa Electron, Node `fs` ou `@duckdb/duckdb-wasm`. Todos recebem `DataEngine` por injeção de dependência.
- **Isolamento de Execução Pesada (Desktop e Web):**
  - **Desktop (Electron):** `@duckdb/node-api` roda dentro de um **`utilityProcess.fork()`** dedicado, com *disk spilling* (`temp_directory`), cancelamento real (`connection.interrupt()`) e respawn automático em caso de timeout ou crash.
  - **Web Fallback:** `@duckdb/duckdb-wasm` (self-hosted em `public/duckdb/`) roda em **Dedicated Web Worker** com timeout e respawn limpo.
- **Zero-Copy no Disco (Desktop):** Arquivos `.parquet`, `.csv` e `.json`/`.jsonl` (incluindo múltiplos arquivos/globs) são montados como `VIEW`s sobre o SSD (`read_parquet`, `read_csv_auto`, `read_json_auto`). Arquivos `.duckdb` são conectados em modo somente leitura (`ATTACH '...' AS alias (READ_ONLY)`).
- **Privacidade & Segurança por Design:**
  - Electron endurecido: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `contextBridge` estrito e `webUtils.getPathForFile(file)` no preload.
  - **Strict Privacy em Relatórios & IA:** Relatórios Markdown/JSON oferecem toggle **"Ocultar amostras de linhas (Metadata-Only)"** (ativado automaticamente quando há PII). A camada de IA (Fase 3) nasce em `offline_only` / `local_ollama_only` / `metadata_only_cloud`.
- **Amostragem Inteligente para Tabelas Grandes:** Acima de `500.000` linhas, scans custosos (regex PII, higiene em dezenas de colunas e busca combinatória de chaves compostas) usam amostra controlada (`USING SAMPLE 100000 ROWS`) com opção de scan completo sob demanda.

### Diagrama de Arquitetura (`v0.3.0`)

```mermaid
flowchart TD
    subgraph UI["Camada de Apresentação — Precision Studio Dark/Light (React 19 + TS + Tailwind v4)"]
        Ingest["Fontes & Conectores READ-ONLY (Alt+1)"]
        XRay["Raio-X da Tabela (Alt+2) & SQL Workbench (Alt+3)"]
        QueryDQ["JOINs/Linter (Alt+4) & Contratos DQ + dbt (Alt+5)"]
        Pipelines["Diff/Recon (Alt+6) & Temporal/SCD2 (Alt+7)"]
        Graphs["Modelagem ER/Star (Alt+8) & Projetos dbt DAG (Alt+9)"]
        AiDrawer["Drawer IA Strict Privacy (Ctrl+Shift+A) · Markdown + Payload Inspector"]
        Settings["Motor & Privacidade (Ctrl+,) · DuckDB + Cofre DPAPI + 5 Provedores IA"]
    end

    subgraph Core["Núcleo Agnóstico (src/core/* — 17 Motores & 37 Regras)"]
        AuditEng["audit/* (Raio-X, JOINs, Linter, DQ, Diff, Temporal/SCD2, ER/Star, dbt)"]
        ConnGuard["connectors/* (readOnlySqlGuard + connectorSqlBuilders)"]
        AiFirewall["ai/* (privacyFirewall Metadata-Only + aiProviders 5 provedores)"]
        Exporters["exporters/* (dbt schema.yml + Relatório MD/JSON LGPD-Safe)"]
    end

    subgraph EngineAbstraction["Abstração de Runtime (src/core/engine/*)"]
        Iface["DataEngine Interface + Runtime Factory"]
        ElecAdapter["ElectronDataEngine (IPC)"]
        WasmAdapter["WasmDataEngine (Web Worker)"]
    end

    subgraph DesktopRuntime["Runtime Desktop (Electron 35 + @duckdb/node-api v1.4.5)"]
        Main["electron/main.ts (Proxy IA + Tier 2 MSSQL/BQ/Snowflake + dbt FS)"]
        Vault["electron/credentialStore.ts (electron.safeStorage / Windows DPAPI)"]
        Preload["electron/preload.ts (contextBridge + webUtils)"]
        UtilProc["electron/duckdbWorker.ts (utilityProcess + NativeDuckDBCore)"]
        Disk["Disco Local (Zero-Copy VIEW / Globs / ATTACH READ_ONLY / Spill)"]
    end

    subgraph WebRuntime["Runtime Web Fallback (@duckdb/duckdb-wasm v1.4.3)"]
        WasmWorker["wasmDuckdb.worker.ts (self-hosted public/duckdb/)"]
        MemFS["Virtual FS (registerFileBuffer + ExcelJS + webkitdirectory)"]
    end

    UI --> Core
    AuditEng --> Iface
    ConnGuard --> Iface
    AiFirewall --> Preload
    Iface --> ElecAdapter
    Iface --> WasmAdapter
    ElecAdapter <--> Preload
    Preload <--> Main
    Main <--> Vault
    Main <--> UtilProc
    UtilProc <--> Disk
    WasmAdapter <--> WasmWorker
    WasmWorker <--> MemFS
```

---

## 2. Roadmap Incremental

### Fase 0 — Fundação Híbrida (`DataEngine` Desktop + Web), Ingestão & SQL Workbench
- Scaffold React 19 + TS + Vite 6 + Tailwind v4 + Electron + esbuild + `electron-builder` + Vitest.
- `ElectronDataEngine` (`utilityProcess` + `@duckdb/node-api` + `temp_directory` + `interrupt()` + respawn) e `WasmDataEngine` (Web Worker local + respawn).
- Ingestão multi-formato: `.parquet` (incl. múltiplos arquivos/glob), `.csv` (delimitador/header/`all_varchar`), `.json`/`.jsonl`, `.xlsx` (seletor de abas offline via `exceljs`), `.duckdb` (`ATTACH READ_ONLY` no Desktop).
- SQL Workbench: Monaco Editor offline com autocomplete dinâmico, `ResultGrid` virtualizado, botão Cancelar Query e histórico local (Dexie.js).
- Gerador de **Dirty Production Fixtures** + testes Vitest rodando contra `@duckdb/node-api` real.

### Fase 1A — Raio-X Automático por Tabela
- `profilingEngine.ts` (Profiling + colunas constantes / 100% nulas / concentração anômala + outliers IQR/P01-P99).
- `hygieneEngine.ts` (nulos disfarçados, espaços, drift de caixa/acento, risco de perda de zeros à esquerda).
- `grainDiscoveryEngine.ts` (auto-descoberta de PK simples e composta 2–3 colunas + teste manual + duplicatas conflitantes + minimalidade).
- `piiScannerEngine.ts` (heurística + regex DuckDB para PII BR/Global + gerador e auditor de `VIEW` mascarada).

### Fase 1B — Auditoria de Queries & Contratos DQ Exportáveis
- `joinAnalyzerEngine.ts` (Visualizador de Explosão de JOINs: Fan-out & Chasm Trap).
- `sqlLinterEngine.ts` (6 anti-patterns SQL estáticos + runtime, incl. `NOT IN` com `NULL` real no DuckDB).
- `dqContractEngine.ts` (`unique`, `not_null`, `accepted_values`, `relationships`, `range`, `cross_column`, `singular_sql`).
- Exportadores: `dbt schema.yml` + Relatório de Auditoria em Markdown/JSON com toggle *Metadata-Only* (redação LGPD).

### Fase 1C — Empacotamento Windows, Build Web & GitHub Releases (`v0.1.0`) — Concluída
- `electron-builder.yml` (Windows NSIS + Portable `.exe`, `asarUnpack: ["node_modules/@duckdb/**"]`).
- GitHub Actions (`ci.yml` + `release.yml` com `SHA256SUMS.txt` no GitHub Releases).
- Redesign **Precision Studio** (Dark & Light Mode sincronizados com Monaco, Command Palette `Ctrl+K`, sidebar recolhível `Ctrl+B`).

### Fase 2 — Auditoria de Pipelines, Séries Temporais & Modelagem ER (`v0.2.0`) — Concluída
- **Fase 2A (`Diff & Reconciliação`):** `schemaDriftEngine.ts`, `batchDiffEngine.ts` (`EXCEPT ALL` + Key-Based *Antes → Depois*), `reconciliationEngine.ts` (*Bronze → Silver → Gold*).
- **Fase 2B (`Temporal & SCD2`):** `temporalAuditEngine.ts` (buracos, mediana/IQR de volume, datas sentinela/futuras, freshness lag, cobertura por grupo), `scd2AuditEngine.ts` (6 checagens `LEAD`/`LAG`, mini-timeline, 3 testes singulares dbt).
- **Fase 2C (`Modelagem ER / Star Schema`):** `ddlDbmlParser.ts` (SQL DDL, DBML, extração DuckDB + export DBML), `schemaModelLinterEngine.ts` (10 regras determinísticas + validação FK `LEFT ANTI JOIN` no DuckDB), canvas interativo com `@xyflow/react` + `@dagrejs/dagre`.

### Fase 3 — IA Strict Privacy, Projetos dbt Locais & Conectores Externos (`v0.3.0`) — Concluída
- **Fase 3A (`Projetos dbt Locais`):** `dbtProjectParser.ts`, `dbtProjectAuditor.ts` (8 regras + reuso do SQL Linter + gerador de `schema.yml`), leitura local via `dialog:pickDirectory` / `webkitdirectory`, grafo DAG interativo com `@xyflow/react` + destaque upstream/downstream (`Alt+9`).
- **Fase 3B (`Conectores Externos READ-ONLY & Cofre`):** `electron/credentialStore.ts` (`electron.safeStorage` Windows DPAPI), `readOnlySqlGuard.ts`, `connectorSqlBuilders.ts`, Tier 1 DuckDB nativo (`sqlite`, `postgres`, `mysql`, `s3`, `gcs`, `https_url`) e Tier 2 (`mssql` via `tedious`, `bigquery` REST v2 + JWT RS256, `snowflake` SQL REST v2) na sub-aba Conectores de `Fontes & Ingestão` (`Alt+1`).
- **Fase 3C (`Assistente IA Strict Privacy`):** `privacyFirewall.ts` (Hard Firewall `Metadata-Only` com 0 linhas brutas/PII), `aiProviders.ts` (Ollama Local loopback-only + Google Gemini + OpenRouter + OpenAI/Compatível + Anthropic Claude), proxy seguro IPC em `electron/main.ts` com chaves no `safeStorage`, Drawer acoplável à direita (`Ctrl+Shift+A`) com **Payload Inspector JSON**, renderizador **Markdown** seguro (`MarkdownMessage.tsx`) e seletor de 3 modos em `Motor & Privacidade` (`Ctrl+,`).

### Fase 4 — DataAudit CLI para Scripts & CI/CD (`v0.4.0`) — Concluída
- **Zero Duplicação de Lógica:** Reaproveita diretamente os 17 motores em `src/core/audit/*`, os exportadores LGPD-safe (`auditReportExporter.ts`, `dbtSchemaYamlExporter.ts`), `NativeDuckDBCore` (via `cli/runtime/nodeDataEngine.ts` com runtime `'node-native'`, timeout com `conn.interrupt()`, temp spill isolado e `SIGINT`) e o scanner dbt compartilhado (`electron/dbtFolderScanner.ts`).
- **Comandos (`dist-cli/dataaudit.cjs` via `bin: dataaudit`):** `xray`, `diff`, `dbt` (sem boot DuckDB), `temporal`, `scd2`, `check` (YAML/JSON validado por `AuditDqRuleSchema`, leitura direta de `dbt schema.yml`, `--auto` e flags inline) e `lint` (estático ou runtime com `--source` e `--join-audit`).
- **Privacidade & CI/CD:** Saída formatada no terminal + `--json` / `--md` / `--out` em modo **Metadata-Only (LGPD Safe)** por padrão (opt-in via `--include-samples`), separação estrita `stdout`/`stderr` para pipes e contrato de exit codes (`0` aprovado, `1` falha de qualidade, `2` uso/configuração, `3` runtime/timeout, `130` `SIGINT`).

### Fase 5 — Produtividade Diária, Exportações, Projetos, Histórico & IA Streaming (`v0.5.0`) — Concluída
- **Exportação SQL Workbench (`.csv`, `.xlsx`, `.parquet`):** `queryResultExporter.ts` com serialização RFC 4180 + BOM, workbooks ExcelJS 100% offline (Node + Browser) e DuckDB zero-copy `COPY (...) TO` para `.parquet`/`.csv` no Desktop e `exportQueryToParquetBuffer` no Wasm.
- **Relatórios Autônomos HTML & PDF (LGPD-Safe):** `auditHtmlReportExporter.ts` (Dark/Light toggle + `@media print` A4 + 0-leak redaction + escape XSS) e canal IPC `export:printHtmlToPdf` (hidden `BrowserWindow` + `webContents.printToPDF`) no Desktop com fallback `window.print()` no Web.
- **Dexie v3 (`workbenchTabs`, `savedProjects`, `auditSnapshots`):** SQL Workbench multi-abas persistidas, modal **Projetos / Workspaces** (`ProjectManagerModal.tsx`) com export/import `.dataaudit.json` (0 credenciais) e re-anexação automática de arquivos locais no Desktop, e **Histórico de Auditorias** (`AuditHistoryPanel.tsx`) no Raio-X com sparkline SVG e deltas entre execuções.
- **IA Streaming Token-a-Token & Botão "Perguntar à IA":** `executeAiCompletionStream` (Ollama NDJSON + Gemini/OpenRouter/OpenAI/Anthropic SSE) com streaming IPC (`ai:completeStreamStart`/`Cancel`/`Event`) e botão `Parar`, além de botões 1-clique **"Perguntar à IA"** em cada achado crítico dos 5 workspaces (Raio-X, JOINs/Linter, Temporal/SCD2, ER/Star e Projetos `dbt`).
- **GitHub Pages Automático:** `.github/workflows/pages.yml` + `docs/.nojekyll` publicando `docs/index.html` e `docs/architecture.html` continuamente na `main`.
