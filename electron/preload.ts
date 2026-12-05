import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  ExecuteQueryOptions,
  IngestSourceRequest,
  RuntimeLimitsConfig,
} from '@/core/engine/types';
import type {
  ElectronDataAuditBridge,
  PickFilesOptions,
  PickSavePathOptions,
  PrintHtmlToPdfOptions,
  SaveBinaryFileOptions,
  SaveTextFileOptions,
} from './ipcProtocol';
import type { AiStreamEvent } from '@/core/types/ai';

const bridge: ElectronDataAuditBridge = {
  isDesktop: true,
  platform: process.platform,
  electronVersion: process.versions.electron ?? 'unknown',

  initEngine: () => ipcRenderer.invoke('duckdb:init'),
  getSnapshot: () => ipcRenderer.invoke('duckdb:snapshot'),
  registerSource: (request: IngestSourceRequest) =>
    ipcRenderer.invoke('duckdb:registerSource', request),
  listXlsxSheets: (source: { filePath?: string; buffer?: ArrayBuffer }) =>
    ipcRenderer.invoke('duckdb:listXlsxSheets', source),
  removeSource: (alias: string) => ipcRenderer.invoke('duckdb:removeSource', alias),
  listTables: () => ipcRenderer.invoke('duckdb:listTables'),
  executeQuery: (sql: string, options?: ExecuteQueryOptions) =>
    ipcRenderer.invoke('duckdb:executeQuery', sql, options),
  cancelQuery: (requestId: string) => ipcRenderer.invoke('duckdb:cancelQuery', requestId),
  updateRuntimeLimits: (limits: RuntimeLimitsConfig) =>
    ipcRenderer.invoke('duckdb:updateLimits', limits),
  resetSession: () => ipcRenderer.invoke('duckdb:resetSession'),

  pickFiles: (options?: PickFilesOptions) => ipcRenderer.invoke('dialog:pickFiles', options),
  pickDirectory: (title?: string) => ipcRenderer.invoke('dialog:pickDirectory', title),
  scanDbtProjectFolder: (dirPath: string) =>
    ipcRenderer.invoke('dbt:scanProjectFolder', dirPath),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  saveTextFile: (options: SaveTextFileOptions) =>
    ipcRenderer.invoke('dialog:saveTextFile', options),
  saveBinaryFile: (options: SaveBinaryFileOptions) =>
    ipcRenderer.invoke('dialog:saveBinaryFile', options),
  pickSavePath: (options: PickSavePathOptions) =>
    ipcRenderer.invoke('dialog:pickSavePath', options),
  printHtmlToPdf: (options: PrintHtmlToPdfOptions) =>
    ipcRenderer.invoke('export:printHtmlToPdf', options),

  listConnectorProfiles: () => ipcRenderer.invoke('connectors:listProfiles'),
  saveConnectorProfile: (input) => ipcRenderer.invoke('connectors:saveProfile', input),
  deleteConnectorProfile: (id) => ipcRenderer.invoke('connectors:deleteProfile', id),
  testConnectorConnection: (profileId) =>
    ipcRenderer.invoke('connectors:testConnection', profileId),
  listRemoteTables: (profileId) => ipcRenderer.invoke('connectors:listRemoteTables', profileId),
  importRemoteTable: (request) => ipcRenderer.invoke('connectors:importRemoteTable', request),

  getAiKeyStatus: () => ipcRenderer.invoke('ai:getKeyStatus'),
  saveAiProviderKey: (provider, apiKey) => ipcRenderer.invoke('ai:saveKey', provider, apiKey),
  deleteAiProviderKey: (provider) => ipcRenderer.invoke('ai:deleteKey', provider),
  listOllamaModels: (baseUrl) => ipcRenderer.invoke('ai:listOllamaModels', baseUrl),
  runAiCompletion: (request) => ipcRenderer.invoke('ai:complete', request),
  startAiStream: (streamId, request) =>
    ipcRenderer.invoke('ai:completeStreamStart', streamId, request),
  cancelAiStream: (streamId) => ipcRenderer.invoke('ai:completeStreamCancel', streamId),
  onAiStreamEvent: (listener: (event: AiStreamEvent) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: AiStreamEvent) => {
      listener(payload);
    };
    ipcRenderer.on('ai:streamEvent', wrapped);
    return () => {
      ipcRenderer.removeListener('ai:streamEvent', wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('dataAuditBridge', bridge);
