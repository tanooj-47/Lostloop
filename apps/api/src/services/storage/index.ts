import { getEnv } from "../../config/env.js";
import { LocalStorageProvider } from "./local-storage-provider.js";
import type { StorageProvider } from "./storage-provider.js";

let storageProvider: StorageProvider | null = null;
let evidenceStorageProvider: StorageProvider | null = null;

export function getStorageProvider(): StorageProvider {
  if (!storageProvider) {
    const env = getEnv();
    storageProvider = new LocalStorageProvider(env.UPLOAD_DIR);
  }
  return storageProvider;
}

export function setStorageProvider(custom: StorageProvider | null): void {
  storageProvider = custom;
}

export function getEvidenceStorageProvider(): StorageProvider {
  if (!evidenceStorageProvider) {
    const env = getEnv();
    evidenceStorageProvider = new LocalStorageProvider(env.EVIDENCE_UPLOAD_DIR);
  }
  return evidenceStorageProvider;
}

export function setEvidenceStorageProvider(custom: StorageProvider | null): void {
  evidenceStorageProvider = custom;
}
