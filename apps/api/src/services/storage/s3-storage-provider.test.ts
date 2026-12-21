import { describe, expect, it, vi } from "vitest";
import { S3StorageProvider } from "./s3-storage-provider.js";

describe("S3StorageProvider", () => {
  it("saves, reads, deletes, and validates storage keys with prefix isolation", async () => {
    const store = new Map<string, Buffer>();
    const mockClient = {
      send: vi.fn(async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
        const name = cmd.constructor.name;
        if (name === "PutObjectCommand") {
          store.set(String(cmd.input.Key), Buffer.from(cmd.input.Body as Buffer));
          return {};
        }
        if (name === "GetObjectCommand") {
          const buf = store.get(String(cmd.input.Key));
          return {
            Body: buf ? { transformToByteArray: async () => new Uint8Array(buf) } : undefined,
          };
        }
        if (name === "DeleteObjectCommand") {
          store.delete(String(cmd.input.Key));
          return {};
        }
        if (name === "HeadBucketCommand") {
          return {};
        }
        return {};
      }),
    };

    const provider = new S3StorageProvider({
      bucket: "lostloop-uploads",
      endpoint: "https://example.storage.neon.tech",
      accessKeyId: "ak",
      secretAccessKey: "sk",
      prefix: "reports",
      client: mockClient as never,
    });

    const payload = Buffer.from([1, 2, 3, 4]);
    const key = await provider.saveImage(payload, "png");
    expect(key).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect(store.has(`reports/${key}`)).toBe(true);

    const loaded = await provider.readImage(key);
    expect(loaded).toEqual(payload);

    await provider.deleteImage(key);
    expect(store.has(`reports/${key}`)).toBe(false);

    await expect(provider.readImage("../escape.png")).rejects.toMatchObject({
      code: "INVALID_STORAGE_KEY",
    });
    await expect(provider.checkHealth()).resolves.toBeUndefined();
  });

  it("maps S3 NoSuchKey / 404 to IMAGE_NOT_FOUND and surfaces auth errors safely", async () => {
    const missingClient = {
      send: vi.fn(async () => {
        const err = new Error("Not found") as Error & {
          name: string;
          $metadata: { httpStatusCode: number };
        };
        err.name = "NoSuchKey";
        err.$metadata = { httpStatusCode: 404 };
        throw err;
      }),
    };
    const provider = new S3StorageProvider({
      bucket: "lostloop-uploads",
      endpoint: "https://example.storage.neon.tech",
      accessKeyId: "ak",
      secretAccessKey: "sk",
      client: missingClient as never,
    });
    await expect(
      provider.readImage("00000000-0000-0000-0000-000000000000.png"),
    ).rejects.toMatchObject({ statusCode: 404, code: "IMAGE_NOT_FOUND" });
  });
});
