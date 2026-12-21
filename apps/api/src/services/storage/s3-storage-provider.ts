import crypto from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../errors/app-error.js";
import type { StorageProvider } from "./storage-provider.js";

const SAFE_STORAGE_KEY_REGEX = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;

const CONTENT_TYPE_MAP: Record<"jpg" | "png" | "webp", string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export interface S3StorageOptions {
  endpoint?: string;
  region?: string;
  bucket?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle?: boolean;
  prefix?: string;
  client?: S3Client;
}

export class S3StorageProvider implements StorageProvider {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly prefix: string;

  constructor(options?: S3StorageOptions) {
    const env = getEnv();
    this.bucket = (options?.bucket ?? env.S3_BUCKET).trim();
    this.prefix = (options?.prefix ?? "reports").replace(/^\/+|\/+$/g, "");
    this.client =
      options?.client ??
      new S3Client({
        endpoint: (options?.endpoint ?? env.S3_ENDPOINT).trim(),
        region: options?.region ?? env.S3_REGION,
        forcePathStyle: options?.forcePathStyle ?? env.S3_FORCE_PATH_STYLE,
        credentials: {
          accessKeyId: (options?.accessKeyId ?? env.S3_ACCESS_KEY_ID).trim(),
          secretAccessKey: (options?.secretAccessKey ?? env.S3_SECRET_ACCESS_KEY).trim(),
        },
      });
  }

  private toObjectKey(storageKey: string): string {
    if (!SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
      throw new AppError("Invalid image storage key", {
        statusCode: 400,
        code: "INVALID_STORAGE_KEY",
      });
    }
    return this.prefix ? `${this.prefix}/${storageKey}` : storageKey;
  }

  async saveImage(buffer: Buffer, extension: "jpg" | "png" | "webp"): Promise<string> {
    const storageKey = `${crypto.randomUUID()}.${extension}`;
    const Key = this.toObjectKey(storageKey);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key,
        Body: buffer,
        ContentType: CONTENT_TYPE_MAP[extension],
      }),
    );
    return storageKey;
  }

  async readImage(storageKey: string): Promise<Buffer> {
    const Key = this.toObjectKey(storageKey);
    try {
      const res = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key,
        }),
      );
      if (!res.Body) {
        throw new AppError("Image not found in object storage", {
          statusCode: 404,
          code: "IMAGE_NOT_FOUND",
        });
      }
      const bytes = await res.Body.transformToByteArray();
      return Buffer.from(bytes);
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      const s3Err = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (s3Err.name === "NoSuchKey" || s3Err.$metadata?.httpStatusCode === 404) {
        throw new AppError("Image not found in object storage", {
          statusCode: 404,
          code: "IMAGE_NOT_FOUND",
        });
      }
      throw err;
    }
  }

  async deleteImage(storageKey: string): Promise<void> {
    const Key = this.toObjectKey(storageKey);
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key,
      }),
    );
  }

  async checkHealth(): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }
}
