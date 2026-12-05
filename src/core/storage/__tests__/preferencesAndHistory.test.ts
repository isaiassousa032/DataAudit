import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearQueryHistory,
  db,
  DEFAULT_USER_PREFERENCES,
  loadUserPreferences,
  recordQueryHistory,
  saveUserPreferences,
} from '../index';

describe('storage (preferences & Dexie query history)', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await clearQueryHistory();
  });

  it('carrega defaults seguros com Strict Privacy ativado por padrão', () => {
    const prefs = loadUserPreferences();
    expect(prefs).toEqual(DEFAULT_USER_PREFERENCES);
    expect(prefs.privacyMode).toBe('offline_only');
    expect(prefs.redactSamplesInExports).toBe(true);
  });

  it('persiste e valida preferências atualizadas (incl. tema e sidebar)', () => {
    const updated = saveUserPreferences({
      memoryLimitMb: 8192,
      queryTimeoutMs: 60000,
      csvAllVarcharByDefault: true,
      theme: 'light',
      sidebarCollapsed: true,
    });
    expect(updated.memoryLimitMb).toBe(8192);
    expect(loadUserPreferences().csvAllVarcharByDefault).toBe(true);
    expect(loadUserPreferences().theme).toBe('light');
    expect(loadUserPreferences().sidebarCollapsed).toBe(true);
  });

  it('grava e limpa histórico SQL no IndexedDB (Dexie)', async () => {
    await recordQueryHistory({
      sql: 'SELECT 1;',
      executedAt: new Date().toISOString(),
      executionTimeMs: 2.5,
      rowCount: 1,
      status: 'success',
    });

    const rows = await db.queryHistory.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].sql).toBe('SELECT 1;');
  });
});
