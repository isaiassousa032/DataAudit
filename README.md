# DataAudit

Ferramenta **Desktop local-first** (com **Fallback Web opcional** via interface `DataEngine` desacoplada) para **auditoria, diagnóstico e validação determinística de dados reais** sobre **DuckDB** — sem enviar nenhum dado corporativo para servidores externos.

> Planejamento arquitetural e roadmap completo em [docs/PLANNING.md](./docs/PLANNING.md).

---

## Principais Recursos (v0.1.0 — Audit Core)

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
   Get-FileHash .\DataAudit-Portable-0.1.0-x64.exe -Algorithm SHA256
   ```

> **Nota transparente sobre o Windows SmartScreen:** por ser um projeto open-source distribuído sem certificado comercial EV Code Signing, o Windows Defender SmartScreen pode mostrar o alerta *"O Windows protegeu o computador"* na primeira execução. Clique em **Mais informações → Executar assim mesmo** (ou valide o hash em `SHA256SUMS.txt` ou utilize a versão **Web Fallback**).

---

## Política de Privacidade

Na v0.1.0, o DataAudit opera **100% offline e determinístico (`Offline Only`)**:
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
O workflow [`.github/workflows/release.yml`](./.github/workflows/release.yml) gera, testa (`DataAudit.exe --smoke-test`), calcula `SHA256SUMS.txt` e publica automaticamente os binários Windows + Web Fallback ao enviar uma tag `v*` (ex.: `git tag v0.1.0 && git push origin v0.1.0`) ou via execução manual em **Actions → Release → Run workflow**.

---

## Próximas Fases (Roadmap Pós-MVP)

- **Fase 2:** Schema Drift & Batch Diff (`EXCEPT ALL`), Reconciliação Bronze→Silver→Gold, Completude Temporal (buracos/datas futuras/sentinela), Integridade SCD Tipo 2 e Linter de Modelagem ER/Star Schema (import DDL/DBML em React Flow).
- **Fase 3:** Assistente IA Strict Privacy (`Metadata-Only` + **Ollama local** + BYOK opcional), auditoria de pastas `dbt` locais no disco e conectores externos (PostgreSQL, MySQL, SQLite, S3/GCS, SQL Server, BigQuery, Snowflake).
