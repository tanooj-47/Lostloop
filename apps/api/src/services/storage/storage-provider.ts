export interface StorageProvider {
  saveImage(buffer: Buffer, extension: "jpg" | "png" | "webp"): Promise<string>;
  readImage(storageKey: string): Promise<Buffer>;
  deleteImage(storageKey: string): Promise<void>;
}
