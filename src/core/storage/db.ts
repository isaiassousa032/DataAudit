import Dexie, { type EntityTable } from 'dexie';
import type { AuditDqRule } from '@/core/types';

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

export class DataAuditDatabase extends Dexie {
  queryHistory!: EntityTable<QueryHistoryRecord, 'id'>;
  savedQueries!: EntityTable<SavedSessionNote, 'id'>;
  dqContracts!: EntityTable<SavedDqContractRecord, 'id'>;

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

export async function deleteDqContract(id: string): Promise<void> {
  await db.dqContracts.delete(id);
}
