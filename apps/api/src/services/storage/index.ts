import { getEnv } from "../../config/env.js";
import { LocalStorageProvider } from "./local-storage-provider.js";
import { S3StorageProvider } from "./s3-storage-provider.js";
import type { StorageProvider } from "./storage-provider.js";

let storageProvider: StorageProvider | null = null;
let evidenceStorageProvider: StorageProvider | null = null;

export function getStorageProvider(): StorageProvider {
  if (!storageProvider) {
    const env = getEnv();
    storageProvider =
      env.STORAGE_PROVIDER === "s3"
        ? new S3StorageProvider({ prefix: "reports" })
        : new LocalStorageProvider(env.UPLOAD_DIR);
  }
  return storageProvider;
}

export function setStorageProvider(custom: StorageProvider | null): void {
  storageProvider = custom;
}

export function getEvidenceStorageProvider(): StorageProvider {
  if (!evidenceStorageProvider) {
    const env = getEnv();
    evidenceStorageProvider =
      env.STORAGE_PROVIDER === "s3"
        ? new S3StorageProvider({ prefix: "evidence" })
        : new LocalStorageProvider(env.EVIDENCE_UPLOAD_DIR);
  }
  return evidenceStorageProvider;
}

export function setEvidenceStorageProvider(custom: StorageProvider | null): void {
  evidenceStorageProvider = custom;
}
