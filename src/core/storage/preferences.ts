import { z } from 'zod';

export const PrivacyModeSchema = z.enum([
  'offline_only',
  'local_ollama_only',
  'metadata_only_cloud',
]);

export type AuditPrivacyMode = z.infer<typeof PrivacyModeSchema>;

export const UiThemeSchema = z.enum(['dark', 'light']);

export type UiTheme = z.infer<typeof UiThemeSchema>;

export const UserPreferencesSchema = z.object({
  queryTimeoutMs: z.number().int().min(3000).max(300000).default(30000),
  maxPreviewRows: z.number().int().min(100).max(50000).default(1000),
  memoryLimitMb: z.number().int().min(256).max(65536).default(4096),
  threads: z.number().int().min(1).max(64).default(4),
  sqlFontSize: z.number().int().min(11).max(20).default(13),
  privacyMode: PrivacyModeSchema.default('offline_only'),
  redactSamplesInExports: z.boolean().default(true),
  csvAllVarcharByDefault: z.boolean().default(false),
  theme: UiThemeSchema.default('dark'),
  sidebarCollapsed: z.boolean().default(false),
});

export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

const STORAGE_KEY = 'dataaudit:preferences:v1';

export const DEFAULT_USER_PREFERENCES: UserPreferences = UserPreferencesSchema.parse({});

export function loadUserPreferences(): UserPreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_USER_PREFERENCES;
    const parsed = JSON.parse(raw);
    const result = UserPreferencesSchema.safeParse(parsed);
    return result.success ? result.data : DEFAULT_USER_PREFERENCES;
  } catch {
    return DEFAULT_USER_PREFERENCES;
  }
}

export function saveUserPreferences(patch: Partial<UserPreferences>): UserPreferences {
  const merged = UserPreferencesSchema.parse({
    ...loadUserPreferences(),
    ...patch,
  });
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // ignora quota excedida
  }
  return merged;
}
