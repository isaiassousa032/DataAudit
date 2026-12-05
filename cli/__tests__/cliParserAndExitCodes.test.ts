// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseCliArgs } from '../cliParser';
import {
  CliUsageError,
  EXIT_AUDIT_FAIL,
  EXIT_OK,
  evaluateGate,
} from '../exitCodes';
import { resolveOutputFormat } from '../formatters/outputDispatcher';
import {
  parseCompanionSourceSpec,
  splitInlineSubTarget,
} from '../runtime/sourceResolver';

describe('CLI Parser, Exit Codes & Helpers', () => {
  it('parseia flags globais e específicas do comando xray', () => {
    const parsed = parseCliArgs([
      'xray',
      'dirty_orders.parquet',
      '--json',
      '--min-score',
      '80',
      '--fail-on-pii',
      '--fail-on',
      'warn',
      '--timeout',
      '15000',
    ]);

    expect(parsed.command).toBe('xray');
    expect(parsed.positionals).toEqual(['dirty_orders.parquet']);
    expect(parsed.globalOpts.json).toBe(true);
    expect(parsed.globalOpts.includeSamples).toBe(false); // Metadata-Only por padrão
    expect(parsed.globalOpts.failOn).toBe('warn');
    expect(parsed.globalOpts.timeoutMs).toBe(15000);
    expect(parsed.rawValues['fail-on-pii']).toBe(true);
    expect(parsed.rawValues['min-score']).toBe('80');
  });

  it('rejeita comando desconhecido e flags inválidas com CliUsageError (exit 2)', () => {
    expect(() => parseCliArgs(['inexistente', 'a.parquet'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['xray', '--flag-nao-existe'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['xray', 'a.parquet', '--fail-on', 'invalido'])).toThrow(
      CliUsageError
    );
    expect(() => parseCliArgs(['xray', 'a.parquet', '--timeout', 'abc'])).toThrow(CliUsageError);
  });

  it('avalia corretamente a matriz de exit codes para --fail-on fail | warn | never', () => {
    expect(evaluateGate({ hasFail: false, hasWarn: false, failOn: 'fail' })).toEqual({
      status: 'pass',
      exitCode: EXIT_OK,
    });
    expect(evaluateGate({ hasFail: false, hasWarn: true, failOn: 'fail' })).toEqual({
      status: 'warn',
      exitCode: EXIT_OK,
    });
    expect(evaluateGate({ hasFail: true, hasWarn: false, failOn: 'fail' })).toEqual({
      status: 'fail',
      exitCode: EXIT_AUDIT_FAIL,
    });
    expect(evaluateGate({ hasFail: false, hasWarn: true, failOn: 'warn' })).toEqual({
      status: 'warn',
      exitCode: EXIT_AUDIT_FAIL,
    });
    expect(evaluateGate({ hasFail: true, hasWarn: true, failOn: 'never' })).toEqual({
      status: 'fail',
      exitCode: EXIT_OK,
    });
  });

  it('infere formato de saída via flags e extensão de --out e bloqueia --json + --md', () => {
    expect(resolveOutputFormat({ json: false, md: false })).toBe('terminal');
    expect(resolveOutputFormat({ json: true, md: false })).toBe('json');
    expect(resolveOutputFormat({ json: false, md: true })).toBe('md');
    expect(resolveOutputFormat({ json: false, md: false, out: 'report.json' })).toBe('json');
    expect(resolveOutputFormat({ json: false, md: false, out: 'report.md' })).toBe('md');
    expect(() => resolveOutputFormat({ json: true, md: true })).toThrow(CliUsageError);
  });

  it('separa sintaxe arquivo::subalvo preservando letra de unidade Windows', () => {
    expect(splitInlineSubTarget('C:\\dados\\warehouse.duckdb::fct_sales')).toEqual({
      fileSpec: 'C:\\dados\\warehouse.duckdb',
      subTarget: 'fct_sales',
    });
    expect(splitInlineSubTarget('C:\\dados\\orders.parquet')).toEqual({
      fileSpec: 'C:\\dados\\orders.parquet',
    });
    expect(parseCompanionSourceSpec('dim_store=C:\\dados\\stores.parquet')).toEqual({
      alias: 'dim_store',
      spec: 'C:\\dados\\stores.parquet',
    });
    expect(parseCompanionSourceSpec('stores.parquet')).toEqual({
      spec: 'stores.parquet',
    });
  });
});
