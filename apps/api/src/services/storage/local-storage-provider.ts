import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../../errors/app-error.js";
import type { StorageProvider } from "./storage-provider.js";

const SAFE_STORAGE_KEY_REGEX = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;

export class LocalStorageProvider implements StorageProvider {
  private readonly baseDir: string;

  constructor(uploadDir: string) {
    this.baseDir = path.resolve(uploadDir);
  }

  private resolveSafePath(storageKey: string): string {
    if (!SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
      throw new AppError("Invalid image storage key", {
        statusCode: 400,
        code: "INVALID_STORAGE_KEY",
      });
    }

    const resolved = path.resolve(this.baseDir, storageKey);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw new AppError("Invalid image path", {
        statusCode: 400,
        code: "INVALID_STORAGE_PATH",
      });
    }
    return resolved;
  }

  async saveImage(buffer: Buffer, extension: "jpg" | "png" | "webp"): Promise<string> {
    await fs.mkdir(this.baseDir, { recursive: true });
    const storageKey = `${crypto.randomUUID()}.${extension}`;
    const targetPath = this.resolveSafePath(storageKey);
    await fs.writeFile(targetPath, buffer);
    return storageKey;
  }

  async readImage(storageKey: string): Promise<Buffer> {
    const targetPath = this.resolveSafePath(storageKey);
    return fs.readFile(targetPath);
  }

  async deleteImage(storageKey: string): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      await fs.unlink(targetPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
  }
}
