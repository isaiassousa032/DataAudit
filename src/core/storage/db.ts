import Dexie, { type EntityTable } from 'dexie';
import type { SupportedSourceFormat } from '@/core/engine/types';
import type { AuditDqRule, TableAuditReport } from '@/core/types';

export interface QueryHistoryRecord {
  id?: number;
  sql: string;
  executedAt: string;
  executionTimeMs: number;
  rowCount: number;
  status: 'success' | 'error' | 'cancelled' | 'timeout';
  errorMessage?: string;
}

export interface SavedSessionNote {
  id: string;
  title: string;
  sql: string;
  updatedAt: string;
}

export interface SavedDqContractRecord {
  id: string;
  targetTable: string;
  name: string;
  rules: AuditDqRule[];
  updatedAt: string;
}

export interface AuditSnapshotRecord {
  id?: number;
  tableName: string;
  recordedAt: string;
  healthScore: number;
  rowCount: number;
  columnCount: number;
  failCount: number;
  warnCount: number;
  infoCount: number;
  piiCount: number;
  degenerateCount: number;
  outlierCount: number;
  hygieneCount: number;
  confirmedPkCount: number;
  schemaHash: string;
}

export interface WorkbenchTabRecord {
  id: string;
  title: string;
  sql: string;
  order: number;
  updatedAt: string;
}

export interface SavedProjectSourceEntry {
  alias: string;
  format: SupportedSourceFormat;
  filePaths?: string[];
  originalFileNames?: string[];
  csvDelimiter?: string;
  csvHasHeader?: boolean;
  allVarchar?: boolean;
  sheetName?: string;
}

export interface SavedProjectRecord {
  id: string;
  name: string;
  description?: string;
  sources: SavedProjectSourceEntry[];
  workbenchTabs: Array<{ id: string; title: string; sql: string }>;
  dqContracts: SavedDqContractRecord[];
  connectorProfileIds: string[];
  selectedTableName?: string | null;
  createdAt: string;
  updatedAt: string;
}

export class DataAuditDatabase extends Dexie {
  queryHistory!: EntityTable<QueryHistoryRecord, 'id'>;
  savedQueries!: EntityTable<SavedSessionNote, 'id'>;
  dqContracts!: EntityTable<SavedDqContractRecord, 'id'>;
  auditSnapshots!: EntityTable<AuditSnapshotRecord, 'id'>;
  workbenchTabs!: EntityTable<WorkbenchTabRecord, 'id'>;
  savedProjects!: EntityTable<SavedProjectRecord, 'id'>;

  constructor() {
    super('DataAuditDB');
    this.version(1).stores({
      queryHistory: '++id, executedAt, status',
      savedQueries: 'id, updatedAt',
    });
    this.version(2).stores({
      queryHistory: '++id, executedAt, status',
      savedQueries: 'id, updatedAt',
      dqContracts: 'id, targetTable, updatedAt',
    });
    this.version(3).stores({
      queryHistory: '++id, executedAt, status',
      savedQueries: 'id, updatedAt',
      dqContracts: 'id, targetTable, updatedAt',
      auditSnapshots: '++id, tableName, recordedAt',
      workbenchTabs: 'id, order, updatedAt',
      savedProjects: 'id, name, updatedAt',
    });
  }
}

export const db = new DataAuditDatabase();

export async function recordQueryHistory(entry: Omit<QueryHistoryRecord, 'id'>): Promise<void> {
  await db.queryHistory.add(entry);
  const count = await db.queryHistory.count();
  if (count > 200) {
    const oldest = await db.queryHistory
      .orderBy('executedAt')
      .limit(count - 200)
      .primaryKeys();
    await db.queryHistory.bulkDelete(oldest);
  }
}

export async function clearQueryHistory(): Promise<void> {
  await db.queryHistory.clear();
}

export async function saveDqContract(contract: SavedDqContractRecord): Promise<void> {
  await db.dqContracts.put(contract);
}

export async function loadDqContractForTable(
  targetTable: string
): Promise<SavedDqContractRecord | undefined> {
  return db.dqContracts.where('targetTable').equals(targetTable).first();
}

export async function listAllDqContracts(): Promise<SavedDqContractRecord[]> {
  return db.dqContracts.orderBy('updatedAt').reverse().toArray();
}

export async function deleteDqContract(id: string): Promise<void> {
  await db.dqContracts.delete(id);
}

export async function recordAuditSnapshotFromReport(
  report: TableAuditReport
): Promise<AuditSnapshotRecord> {
  const entry: Omit<AuditSnapshotRecord, 'id'> = {
    tableName: report.tableName,
    recordedAt: report.computedAt || new Date().toISOString(),
    healthScore: report.healthScore,
    rowCount: report.profiling.rowCount,
    columnCount: report.profiling.columnCount,
    failCount: report.counts.fail,
    warnCount: report.counts.warn,
    infoCount: report.counts.info,
    piiCount: report.piiScan.findings.length,
    degenerateCount: report.degenerateColumns.length,
    outlierCount: report.outliers.length,
    hygieneCount: report.stringHygiene.length,
    confirmedPkCount: report.grainDiscovery.confirmedKeys.length,
    schemaHash: report.profiling.schemaHash,
  };
  const id = await db.auditSnapshots.add(entry);

  // Mantém até 50 snapshots mais recentes por tabela
  const allForTable = await db.auditSnapshots
    .where('tableName')
    .equals(report.tableName)
    .sortBy('recordedAt');
  if (allForTable.length > 50) {
    const excessIds = allForTable
      .slice(0, allForTable.length - 50)
      .map((s) => s.id)
      .filter((x): x is number => typeof x === 'number');
    if (excessIds.length > 0) {
      await db.auditSnapshots.bulkDelete(excessIds);
    }
  }

  return { ...entry, id };
}

export async function listAuditSnapshotsForTable(
  tableName: string
): Promise<AuditSnapshotRecord[]> {
  return db.auditSnapshots.where('tableName').equals(tableName).sortBy('recordedAt');
}

export async function clearAuditSnapshotsForTable(tableName: string): Promise<void> {
  await db.auditSnapshots.where('tableName').equals(tableName).delete();
}

export async function loadWorkbenchTabs(): Promise<WorkbenchTabRecord[]> {
  return db.workbenchTabs.orderBy('order').toArray();
}

export async function saveWorkbenchTabs(
  tabs: Array<{ id: string; title: string; sql: string; updatedAt?: string }>
): Promise<void> {
  const now = new Date().toISOString();
  const records: WorkbenchTabRecord[] = tabs.map((t, index) => ({
    id: t.id,
    title: t.title,
    sql: t.sql,
    order: index,
    updatedAt: t.updatedAt ?? now,
  }));
  await db.transaction('rw', db.workbenchTabs, async () => {
    await db.workbenchTabs.clear();
    if (records.length > 0) {
      await db.workbenchTabs.bulkPut(records);
    }
  });
}

export async function listSavedProjects(): Promise<SavedProjectRecord[]> {
  return db.savedProjects.orderBy('updatedAt').reverse().toArray();
}

export async function saveProjectWorkspace(project: SavedProjectRecord): Promise<void> {
  await db.savedProjects.put(project);
}

export async function deleteSavedProject(id: string): Promise<void> {
  await db.savedProjects.delete(id);
}
