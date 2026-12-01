# DataAudit

Ferramenta **Desktop local-first** (com **fallback Web opcional** via interface `DataEngine` desacoplada) para **auditoria e validação determinística de dados reais** sobre **DuckDB**.

- **Desktop (Alvo Principal):** Electron + `@duckdb/node-api` rodando em `utilityProcess` isolado — consultas zero-copy direto do SSD (`.parquet`, `.csv`, `.json`/`.jsonl`, múltiplos arquivos/globs), `.xlsx` multi-abas 100% offline via `exceljs`, `.duckdb` anexado em `READ_ONLY`, *disk spilling* fora da RAM e cancelamento nativo (`conn.interrupt()`).
- **Fallback Web (100% Browser):** Mesma UI React + `@duckdb/duckdb-wasm` em Dedicated Web Worker para ambientes corporativos onde a instalação de `.exe` é restrita.
- **Privacidade por Design:** Modo **Offline Only** por padrão — nenhum arquivo ou amostra de dados sai da máquina.

> Planejamento arquitetural e roadmap completo em [docs/PLANNING.md](./docs/PLANNING.md).

## Como Rodar Localmente (Fase 0)

```bash
# 1. Instalar dependências (sincroniza automaticamente os bundles DuckDB-Wasm em public/duckdb/)
npm install --legacy-peer-deps

# 2. Rodar em modo Desktop (Electron + DuckDB Nativo)
npm run dev:desktop

# 3. Ou rodar em modo Fallback Web (DuckDB-Wasm no navegador em http://127.0.0.1:5185)
npm run dev:web
```

## Scripts de Teste & Build

```bash
# Gerar fixtures multi-formato (.parquet, .csv, .jsonl, .xlsx, .duckdb) para testes
npm run generate:fixtures

# Verificação de tipos (Frontend + Electron) e suíte Vitest sobre @duckdb/node-api real
npm run typecheck
npm test

# Builds de produção
npm run build:web       # Gera dist-web/ (Fallback Web)
npm run build:electron  # Gera dist-electron/ + dist-renderer/
npm run dist:win        # Empacota Windows NSIS + Portable .exe em release/
```
