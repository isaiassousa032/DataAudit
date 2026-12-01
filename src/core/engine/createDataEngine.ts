import { ElectronDataEngine } from './electronEngine';
import type { DataEngine } from './types';
import { WasmDataEngine } from './wasmEngine';
import type { DataAuditDesktopBridge } from './windowBridge';

export function getDesktopBridge(): DataAuditDesktopBridge | null {
  if (typeof window !== 'undefined' && window.dataAuditBridge?.isDesktop) {
    return window.dataAuditBridge;
  }
  return null;
}

export function isDesktopRuntime(): boolean {
  return getDesktopBridge() !== null;
}

export function createDataEngine(): DataEngine {
  const bridge = getDesktopBridge();
  if (bridge) {
    return new ElectronDataEngine(bridge);
  }
  return new WasmDataEngine();
}

let singletonEngine: DataEngine | null = null;

export function getDataEngine(): DataEngine {
  if (!singletonEngine) {
    singletonEngine = createDataEngine();
  }
  return singletonEngine;
}
