import fs from 'node:fs/promises';
import path from 'node:path';
import {
  analyzeJoinSteps,
  lintSqlQuery,
  sanitizeDbtSqlForLinter,
} from '@/core/audit';
import type { JoinStepAnalysis } from '@/core/types';
import {
  assertPositionalCount,
  getBoolFlag,
  getStringFlag,
  getStringListFlag,
  type ParsedCliInvocation,
} from '../cliParser';
import { CliUsageError, evaluateGate } from '../exitCodes';
import { emitCommandOutput } from '../formatters/outputDispatcher';
import { renderLintTerminal } from '../formatters/renderers';
import type { NodeDataEngine } from '../runtime/nodeDataEngine';
import {
  parseCompanionSourceSpec,
  resolveAndRegisterSource,
} from '../runtime/sourceResolver';

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function runLintCommand(
  invocation: ParsedCliInvocation,
  engine?: NodeDataEngine
): Promise<number> {
  const values = invocation.rawValues;
  const inlineSql = getStringFlag(values, 'sql');
  const dbtJinja = getBoolFlag(values, 'dbt-jinja');
  const joinAudit = getBoolFlag(values, 'join-audit');
  const sourceSpecs = getStringListFlag(values, 'source');

  if (joinAudit && sourceSpecs.length === 0) {
    throw new CliUsageError(
      'A flag --join-audit exige ao menos um dataset montado via --source <alias=arquivo>.'
    );
  }

  let rawSql: string;
  let targetLabel: string;

  if (inlineSql) {
    assertPositionalCount('lint', invocation.positionals, {
      min: 0,
      max: 0,
      usageExample: 'dataaudit lint --sql "SELECT col FROM tabela"',
    });
    rawSql = inlineSql;
    targetLabel = '<inline --sql>';
  } else {
    assertPositionalCount('lint', invocation.positionals, {
      min: 1,
      max: 1,
      usageExample: 'dataaudit lint query.sql',
    });
    const fileArg = invocation.positionals[0];
    if (fileArg === '-') {
      rawSql = await readStdinText();
      targetLabel = '<stdin>';
    } else {
      const resolved = path.resolve(fileArg);
      try {
        rawSql = await fs.readFile(resolved, 'utf8');
      } catch {
        throw new CliUsageError(`Arquivo SQL não encontrado ou inacessível: ${resolved}`);
      }
      targetLabel = path.basename(resolved);
    }
  }

  const sqlToLint = dbtJinja ? sanitizeDbtSqlForLinter(rawSql) : rawSql;
  if (!sqlToLint.trim()) {
    throw new CliUsageError('A consulta SQL de entrada está vazia.');
  }

  if (sourceSpecs.length > 0 && engine) {
    for (const rawSpec of sourceSpecs) {
      const parsed = parseCompanionSourceSpec(rawSpec);
      await resolveAndRegisterSource(engine, parsed.spec, { alias: parsed.alias });
    }
  }

  const sqlLint = await lintSqlQuery(sqlToLint, sourceSpecs.length > 0 ? engine : undefined);
  let joinAnalysis: JoinStepAnalysis | undefined;

  if (joinAudit && engine) {
    joinAnalysis = await analyzeJoinSteps(engine, sqlToLint);
  }

  const lintHasFail = sqlLint.findings.some((f) => f.severity === 'fail');
  const lintHasWarn = sqlLint.findings.some((f) => f.severity === 'warn');
  const joinHasFail = Boolean(
    joinAnalysis && (joinAnalysis.hasFanout || joinAnalysis.hasPotentialChasmTrap)
  );
  const joinHasWarn = Boolean(
    joinAnalysis && joinAnalysis.steps.some((s) => s.severity === 'warning')
  );

  const gate = evaluateGate({
    hasFail: lintHasFail || joinHasFail,
    hasWarn: lintHasWarn || joinHasWarn,
    failOn: invocation.globalOpts.failOn,
  });

  await emitCommandOutput({
    globalOpts: invocation.globalOpts,
    exportInput: {
      sqlLint,
      joinAnalysis,
      title: `Relatório SQL Linter${joinAnalysis ? ' & JOIN Audit' : ''} — ${targetLabel}`,
      cliMeta: {
        command: 'lint',
        status: gate.status,
        exitCode: gate.exitCode,
        failOn: invocation.globalOpts.failOn,
        executionTimeMs: Math.round(
          (sqlLint.executionTimeMs + (joinAnalysis?.executionTimeMs ?? 0)) * 100
        ) / 100,
      },
    },
    renderTerminal: (theme, redact) =>
      renderLintTerminal(sqlLint, joinAnalysis, targetLabel, redact, theme),
  });

  return gate.exitCode;
}
