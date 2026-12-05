# DataAudit

Ferramenta **Desktop local-first** (com **Fallback Web opcional** via interface `DataEngine` desacoplada) para **auditoria, diagnóstico e validação determinística de dados reais** sobre **DuckDB** — sem enviar nenhum dado corporativo para servidores externos.

> **Documentação offline em HTML:** [Guia de Uso (`docs/index.html`)](./docs/index.html) · [Documentação Técnica & Arquitetura (`docs/architecture.html`)](./docs/architecture.html) · [Planejamento & Roadmap (`docs/PLANNING.md`)](./docs/PLANNING.md)

---

## Principais Recursos (v0.2.0 — Audit Core + Auditoria de Pipelines & Modelagem)

- **Interface Precision Studio (Dark & Light Mode):**
  - Alternância instantânea entre tema Escuro e Claro sincronizada com o Monaco Editor e o canvas ER, barra lateral recolhível (`Ctrl+B`), Command Palette global (`Ctrl+K`), barra de status IDE e atalhos `Alt+1..9`.
- **Ingestão Local Multi-Formato (Zero-Copy no Desktop):**
  - `.parquet` (incluindo múltiplos arquivos e padrões glob como `C:\dados\vendas_2026\*.parquet`), `.csv`/`.tsv` (delimitador + modo `all_varchar` para preservar zeros à esquerda), `.json`/`.jsonl`, `.xlsx` multi-abas 100% offline (`exceljs`) e `.duckdb` (`ATTACH READ_ONLY` instantâneo no Desktop).
- **SQL Workbench Completo:**
  - Monaco Editor 100% offline com autocomplete dinâmico do schema carregado, `ResultGrid` virtualizado, cancelamento nativo (`conn.interrupt()`) sem travar a UI e histórico local no IndexedDB (Dexie.js).
- **Raio-X Automático por Tabela (1-Click Audit):**
  - **Profiling, Colunas Degeneradas & Outliers:** `SUMMARIZE` + exatos, detecção de colunas 100% nulas, constantes e com alta concentração/sentinelas, cercas Tukey (`1.5×IQR`), `P01`/`P50`/`P99`, valores negativos, Top 8 e histogramas numéricos.
  - **Higiene de Strings & Zeros à Esquerda:** nulos disfarçados (`""`, `"N/A"`, `"null"`, `"-"`, etc.), espaços sobrando/duplos, drift de caixa e acentuação (`strip_accents`), e alerta de perda de zeros à esquerda (CPF, CNPJ, CEP e códigos).
  - **Auto-Descoberta de Grão & Unicidade:** detecta PKs simples e compostas (2–3 colunas) com garantia de minimalidade, sinaliza quase-PKs e exibe as linhas conflitantes exatas no validador manual.
  - **Scanner Automático PII / LGPD:** detecção por heurística de nome + regex DuckDB (CPF, CNPJ, e-mail, telefone BR, CEP, cartão, IP, nome e data de nascimento), gerador automático de `VIEW` mascarada (`sha256`/regex/generalização) e auditor anti-vazamento em runtime.
- **Auditoria de Queries (`JOINs & SQL Linter`):**
  - **Visualizador de Explosão de JOINs:** cascata linha a linha detectando *Fan-out* e *Chasm Trap* (suportando CTEs `WITH ...`) com amostra das chaves duplicadas na tabela da direita.
  - **Linter de 6 Anti-Patterns SQL:** `LEFT JOIN` sabotado no `WHERE`, `NOT IN (SELECT ...)` com **verificação runtime de NULLs no DuckDB**, divisão sem `NULLIF`, `AVG()` sobre agregados/razões, `DISTINCT ON`/`ORDER BY` não determinístico e `SELECT *`.
- **Contratos DQ + Cross-Column & Exportações para Trabalho:**
  - Construtor de contratos (`unique`, `not_null`, `accepted_values`, `relationships`, `range`, **`cross_column`** com `ignore_nulls` vs `fail_on_null`, e `singular_sql`) com sugestão automática em 1 clique a partir do Raio-X e persistência local.
  - Exportação direta para **`dbt schema.yml`** (`version: 2`, `data_tests:`, tags `meta.pii` + testes singulares `tests/assert_*.sql`) e **Relatório de Auditoria em Markdown / JSON** com modo **Metadata-Only (LGPD Safe)** ativado por padrão (0 linhas brutas/PII no texto exportado).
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

---

## Desktop vs. Fallback Web

| Capacidade | **Desktop (Electron + `@duckdb/node-api`)** | **Web Fallback (`@duckdb/duckdb-wasm`)** |
|---|---|---|
| Execução 100% local / Offline Only | Sim | Sim |
| Leitura direta do SSD (Zero-Copy `VIEW`, multi-GB) | Sim (com *disk spilling* fora da RAM) | Memória da aba (recomendado até ~300 MB) |
| Padrões glob (`vendas/*.parquet`) | Sim | Não |
| Anexar bancos `.duckdb` (`ATTACH READ_ONLY`) | Sim | Não |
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
   Get-FileHash .\DataAudit-Portable-0.2.0-x64.exe -Algorithm SHA256
   ```

> **Nota transparente sobre o Windows SmartScreen:** por ser um projeto open-source distribuído sem certificado comercial EV Code Signing, o Windows Defender SmartScreen pode mostrar o alerta *"O Windows protegeu o computador"* na primeira execução. Clique em **Mais informações → Executar assim mesmo** (ou valide o hash em `SHA256SUMS.txt` ou utilize a versão **Web Fallback**).

---

## Política de Privacidade

Na v0.2.0, o DataAudit opera **100% offline e determinístico (`Offline Only`)**:
- Zero telemetria, zero backend externo, zero upload de arquivos.
- Exportações de relatório em Markdown/JSON ativam automaticamente o modo **Ocultar amostras de linhas (Metadata-Only · LGPD Safe)** quando há PII detectado.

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

# Builds de produção e empacotamento Windows
npm run build:web       # Gera dist-web/ (Web Fallback)
npm run build:electron  # Gera dist-electron/ + dist-renderer/
npm run dist:win:dir    # Smoke build desempacotado em release/win-unpacked/
npm run dist:win        # Gera instalador NSIS + Portable .exe em release/
npm run checksums:release
```

### Publicando uma nova Release no GitHub
O workflow [`.github/workflows/release.yml`](./.github/workflows/release.yml) gera, testa (`DataAudit.exe --smoke-test`), calcula `SHA256SUMS.txt` e publica automaticamente os binários Windows + Web Fallback ao enviar uma tag `v*` (ex.: `git tag v0.2.0 && git push origin v0.2.0`) ou via execução manual em **Actions → Release → Run workflow**.

---

## Próximas Fases (Roadmap Pós-v0.2)

- **Fase 3:** Assistente IA Strict Privacy (`Metadata-Only` + **Ollama local** + BYOK opcional), auditoria de pastas `dbt` locais no disco (DAG + lineage) e conectores externos (PostgreSQL, MySQL, SQLite, S3/GCS, SQL Server, BigQuery, Snowflake).
