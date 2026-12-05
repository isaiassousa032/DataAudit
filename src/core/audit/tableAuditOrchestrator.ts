import type { DataEngine } from '@/core/engine/types';
import type {
  AuditExecutiveHighlight,
  AuditSeverity,
  TableAuditReport,
} from '@/core/types';
import { discoverTableGrain } from './grainDiscoveryEngine';
import { scanTableStringHygiene } from './hygieneEngine';
import { scanTablePii } from './piiScannerEngine';
import {
  computeTableProfile,
  detectDegenerateColumns,
  detectNumericOutliers,
} from './profilingEngine';
import { DEFAULT_AUDIT_SAMPLE_ROWS, DEFAULT_LARGE_TABLE_THRESHOLD } from './sqlHelpers';

const SEVERITY_ORDER: Record<AuditSeverity, number> = {
  fail: 0,
  warn: 1,
  info: 2,
  ok: 3,
};

/**
 * Orquestra o Raio-X Automático completo ("1-Click Table Audit") de forma
 * 100% agnóstica ao motor (funciona idêntico no Desktop Nativo e no Web Fallback).
 */
export async function runTableAudit(
  engine: DataEngine,
  tableName: string,
  options?: { forceFullScan?: boolean }
): Promise<TableAuditReport> {
  const startedAt = performance.now();

  const profiling = await computeTableProfile(engine, tableName);
  const isSampled =
    !options?.forceFullScan && profiling.rowCount > DEFAULT_LARGE_TABLE_THRESHOLD;

  const degenerateColumns = await detectDegenerateColumns(engine, tableName, profiling, options);
  const outliers = await detectNumericOutliers(engine, tableName, profiling, options);
  const stringHygiene = await scanTableStringHygiene(engine, tableName, profiling, options);
  const grainDiscovery = await discoverTableGrain(engine, tableName, profiling);
  const piiScan = await scanTablePii(engine, tableName, profiling, options);

  const highlights: AuditExecutiveHighlight[] = [];

  for (const deg of degenerateColumns) {
    highlights.push({
      id: `deg:${deg.columnName}:${deg.kind}`,
      category: 'profiling',
      severity: deg.severity,
      title:
        deg.kind === 'all_null'
          ? `Coluna 100% nula: ${deg.columnName}`
          : deg.kind === 'constant_value'
            ? `Coluna constante: ${deg.columnName}`
            : `Concentração elevada em ${deg.columnName}`,
      detail: deg.detail,
      targetColumn: deg.columnName,
      investigationSql: deg.investigationSql,
    });
  }

  for (const out of outliers) {
    highlights.push({
      id: `out:${out.columnName}`,
      category: 'outliers',
      severity: out.severity,
      title: `Outliers / extremos em ${out.columnName}`,
      detail: `${out.outlierCount.toLocaleString('pt-BR')} valor(es) fora da cerca IQR [${out.lowerFence}, ${out.upperFence}]${
        out.negativeCount > 0 ? ` · ${out.negativeCount} negativo(s)` : ''
      }.`,
      targetColumn: out.columnName,
      investigationSql: out.investigationSql,
    });
  }

  for (const hyg of stringHygiene) {
    const labelMap = {
      disguised_nulls: 'Nulos disfarçados',
      leading_trailing_space: 'Espaços sobrando',
      case_accent_drift: 'Drift de caixa/acentos',
      leading_zero_risk: 'Risco de zeros à esquerda',
    } as const;
    highlights.push({
      id: `hyg:${hyg.columnName}:${hyg.kind}`,
      category: 'hygiene',
      severity: hyg.severity,
      title: `${labelMap[hyg.kind]}: ${hyg.columnName}`,
      detail: hyg.detail,
      targetColumn: hyg.columnName,
      investigationSql: hyg.investigationSql,
    });
  }

  if (profiling.rowCount > 0 && grainDiscovery.confirmedKeys.length === 0) {
    const nearMiss = grainDiscovery.nearMissKeys[0];
    highlights.push({
      id: 'grain:no_pk',
      category: 'grain',
      severity: 'fail',
      title: 'Nenhuma Chave Primária (PK) única encontrada',
      detail: nearMiss
        ? `Nenhuma combinação testada garantiu unicidade. "${nearMiss.columns.join(', ')}" é quase PK (${nearMiss.duplicateGroupCount} grupo(s) duplicado(s)).`
        : 'Nenhuma coluna simples ou composta (2–3 colunas) garantiu unicidade nas linhas da tabela.',
      targetColumn: nearMiss?.columns[0],
    });
  }

  for (const pii of piiScan.findings) {
    highlights.push({
      id: `pii:${pii.columnName}:${pii.piiType}`,
      category: 'pii',
      severity: pii.severity,
      title: `PII / LGPD (${pii.piiType.toUpperCase()}): ${pii.columnName}`,
      detail: `Detectado via ${
        pii.detectionSource === 'name_and_regex'
          ? 'nome + regex'
          : pii.detectionSource === 'regex_content'
            ? 'conteúdo regex'
            : 'heurística de nome'
      } (${Math.round(pii.matchRatio * 100)}% das linhas não nulas) · mascaramento recomendado: ${pii.recommendedMasking}.`,
      targetColumn: pii.columnName,
    });
  }

  highlights.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  const counts = {
    fail: highlights.filter((h) => h.severity === 'fail').length,
    warn: highlights.filter((h) => h.severity === 'warn').length,
    info: highlights.filter((h) => h.severity === 'info').length,
  };

  // Penalização transparente: -14 por crítico, -6 por alerta, -2 por info
  const rawScore = 100 - counts.fail * 14 - counts.warn * 6 - counts.info * 2;
  const healthScore = Math.max(0, Math.min(100, rawScore));

  return {
    tableName,
    computedAt: new Date().toISOString(),
    totalExecutionMs: Math.round((performance.now() - startedAt) * 100) / 100,
    samplingApplied: {
      isSampled,
      sampleSize: isSampled ? DEFAULT_AUDIT_SAMPLE_ROWS : undefined,
      totalRows: profiling.rowCount,
    },
    healthScore,
    counts,
    highlights,
    profiling,
    degenerateColumns,
    outliers,
    stringHygiene,
    grainDiscovery,
    piiScan,
  };
}
