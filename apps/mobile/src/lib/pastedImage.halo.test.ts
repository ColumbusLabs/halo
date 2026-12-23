import * as NodeCrypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts/chatAttachment";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";

import {
  isHaloNativePastedImageAvailable,
  prepareNativePastedImage,
  setHaloPastedImageInspectorForTest,
  type NativePastedImageInspection,
} from "./pastedImage.halo";

/** Simulates `HaloPastedImage.swift`'s chunked multiple-of-three Base64 SHA-256 computation. */
function chunkedBase64Sha256(bytes: Uint8Array, chunkSize = 48 * 1024): string {
  const hash = NodeCrypto.createHash("sha256");
  let carry = Buffer.alloc(0);
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const chunk = Buffer.from(bytes.subarray(offset, offset + chunkSize));
    const combined = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
    const rem = combined.length % 3;
    const encodable = combined.length - rem;
    if (encodable > 0) {
      hash.update(combined.subarray(0, encodable).toString("base64"), "utf8");
    }
    carry = rem > 0 ? combined.subarray(encodable) : Buffer.alloc(0);
  }
  if (carry.length > 0) {
    hash.update(carry.toString("base64"), "utf8");
  }
  return hash.digest("hex");
}

function makePngHeader(width: number, height: number, extraBytes = 0): Uint8Array {
  const bytes = new Uint8Array(24 + extraBytes);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

function makeMemoryInspector(
  store: Map<string, Uint8Array>,
): (uri: string, computeDigest: boolean) => Promise<NativePastedImageInspection> {
  return async (uri, computeDigest) => {
    const bytes = store.get(uri);
    if (!bytes) throw new Error(`missing file: ${uri}`);
    return {
      sizeBytes: bytes.byteLength,
      mimeType: imageMimeTypeFromBytes(bytes.subarray(0, 12)),
      contentDigest: computeDigest ? chunkedBase64Sha256(bytes) : null,
    };
  };
}

describe("native pasted image pipeline", () => {
  afterEach(() => {
    setHaloPastedImageInspectorForTest(undefined);
  });

  it("matches full-string Base64 SHA-256 across multiple-of-three chunk boundaries", () => {
    for (const length of [0, 1, 2, 3, 4, 48 * 1024 - 1, 48 * 1024, 48 * 1024 + 1, 150_000]) {
      const data = new Uint8Array(length);
      for (let i = 0; i < length; i++) data[i] = (i * 31 + 7) & 0xff;
      const expected = NodeCrypto.createHash("sha256")
        .update(Buffer.from(data).toString("base64"), "utf8")
        .digest("hex");
      expect(chunkedBase64Sha256(data)).toBe(expected);
      expect(chunkedBase64Sha256(data, 4097)).toBe(expected);
    }
  });

  it("keeps eligible original PNG/GIF bytes untouched and computes digest natively", async () => {
    const png = makePngHeader(800, 600, 128);
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0]);
    const pngUri = "file:///tmp/t3-composer-paste/shot.png";
    const gifUri = "file:///tmp/t3-composer-paste/anim.gif";
    const store = new Map<string, Uint8Array>([
      [pngUri, png],
      [gifUri, gif],
    ]);
    const fitImageFile = vi.fn(async () => null);
    const renderImageFile = vi.fn(async () => {
      throw new Error("should not render");
    });

    const pngResult = await prepareNativePastedImage({
      uri: pngUri,
      reportedMimeType: "image/png",
      fallbackMimeType: "image/png",
      isPreviewCopy: false,
      inspect: makeMemoryInspector(store),
      fitImageFile,
      renderImageFile,
    });
    expect(pngResult).toEqual({
      kind: "ready",
      sourceUri: pngUri,
      sourceMimeType: "image/png",
      mimeType: "image/png",
      sizeBytes: png.byteLength,
      contentDigest: NodeCrypto.createHash("sha256")
        .update(Buffer.from(png).toString("base64"), "utf8")
        .digest("hex"),
      temporaryUris: [],
    });
    expect(fitImageFile).toHaveBeenCalledTimes(1);
    expect(renderImageFile).not.toHaveBeenCalled();

    // GIF is not downscalable, so fitImageFile is skipped to preserve animation.
    fitImageFile.mockClear();
    const gifResult = await prepareNativePastedImage({
      uri: gifUri,
      reportedMimeType: "image/gif",
      fallbackMimeType: "image/gif",
      isPreviewCopy: false,
      inspect: makeMemoryInspector(store),
      fitImageFile,
      renderImageFile,
    });
    expect(gifResult).toEqual(
      expect.objectContaining({
        kind: "ready",
        sourceUri: gifUri,
        mimeType: "image/gif",
        sizeBytes: gif.byteLength,
      }),
    );
    expect(fitImageFile).not.toHaveBeenCalled();
  });

  it("detects preview MIME from magic bytes, converts unsupported formats to JPEG, and tracks temp cleanup", async () => {
    const heic = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const srcUri = "file:///tmp/t3-composer-paste/preview-copy";
    const renderedUri = "file:///cache/converted.jpeg";
    const store = new Map<string, Uint8Array>([
      [srcUri, heic],
      [renderedUri, jpeg],
    ]);
    const temporaryUris = [srcUri];
    const renderImageFile = vi.fn(async () => ({ uri: renderedUri, sizeBytes: jpeg.byteLength }));

    const result = await prepareNativePastedImage({
      uri: srcUri,
      reportedMimeType: "image/png",
      fallbackMimeType: "image/png",
      isPreviewCopy: true,
      resizeImages: false,
      temporaryUris,
      inspect: makeMemoryInspector(store),
      renderImageFile,
    });

    expect(renderImageFile).toHaveBeenCalledWith(srcUri, "jpeg", { resize: false });
    expect(result).toEqual(
      expect.objectContaining({
        kind: "ready",
        sourceUri: renderedUri,
        sourceMimeType: "image/*",
        mimeType: "image/jpeg",
        sizeBytes: jpeg.byteLength,
      }),
    );
    expect(temporaryUris).toEqual([srcUri, renderedUri]);
  });

  it("falls back to JPEG when an oversized PNG stays above 10 MB and tracks all temporary files", async () => {
    const hugePng = makePngHeader(3000, 3000, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 100);
    const stillHugePng = makePngHeader(2000, 2000, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 10);
    const smallJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6]);
    const srcUri = "file:///tmp/t3-composer-paste/huge.png";
    const pngTmpUri = "file:///cache/scaled.png";
    const jpegTmpUri = "file:///cache/fallback.jpeg";
    const store = new Map<string, Uint8Array>([
      [srcUri, hugePng],
      [pngTmpUri, stillHugePng],
      [jpegTmpUri, smallJpeg],
    ]);
    const temporaryUris = [srcUri];
    const renderImageFile = vi.fn(async (_uri: string, format?: "jpeg" | "png") =>
      format === "png"
        ? { uri: pngTmpUri, sizeBytes: stillHugePng.byteLength }
        : { uri: jpegTmpUri, sizeBytes: smallJpeg.byteLength },
    );

    const result = await prepareNativePastedImage({
      uri: srcUri,
      reportedMimeType: "image/png",
      fallbackMimeType: "image/png",
      isPreviewCopy: false,
      resizeImages: false,
      temporaryUris,
      inspect: makeMemoryInspector(store),
      renderImageFile,
    });

    expect(result).toEqual(
      expect.objectContaining({
        kind: "ready",
        sourceUri: jpegTmpUri,
        mimeType: "image/jpeg",
        sizeBytes: smallJpeg.byteLength,
      }),
    );
    expect(temporaryUris).toEqual([srcUri, pngTmpUri, jpegTmpUri]);
  });

  it("rejects empty or still-oversized files while preserving cleanup list", async () => {
    const emptyUri = "file:///tmp/t3-composer-paste/empty.png";
    const hugeUri = "file:///tmp/t3-composer-paste/still-huge.png";
    const hugeJpegUri = "file:///cache/still-huge.jpeg";
    const hugeBytes = new Uint8Array(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 50);
    const store = new Map<string, Uint8Array>([
      [emptyUri, new Uint8Array(0)],
      [hugeUri, hugeBytes],
      [hugeJpegUri, hugeBytes],
    ]);

    const emptyTemp = [emptyUri];
    expect(
      await prepareNativePastedImage({
        uri: emptyUri,
        reportedMimeType: "image/png",
        fallbackMimeType: "image/png",
        isPreviewCopy: false,
        temporaryUris: emptyTemp,
        inspect: makeMemoryInspector(store),
        fitImageFile: async () => null,
      }),
    ).toEqual({ kind: "unreadable", temporaryUris: emptyTemp });

    const hugeTemp = [hugeUri];
    expect(
      await prepareNativePastedImage({
        uri: hugeUri,
        reportedMimeType: "image/gif",
        fallbackMimeType: "image/gif",
        isPreviewCopy: false,
        temporaryUris: hugeTemp,
        inspect: makeMemoryInspector(store),
        renderImageFile: async () => ({ uri: hugeJpegUri, sizeBytes: hugeBytes.byteLength }),
      }),
    ).toEqual({ kind: "oversized", temporaryUris: [hugeUri, hugeJpegUri] });
  });

  it("gates availability to file: URIs when native inspector is present and returns null otherwise", async () => {
    setHaloPastedImageInspectorForTest(null);
    expect(isHaloNativePastedImageAvailable("file:///tmp/a.png")).toBe(false);
    expect(
      await prepareNativePastedImage({
        uri: "file:///tmp/a.png",
        reportedMimeType: "image/png",
        fallbackMimeType: "image/png",
        isPreviewCopy: false,
      }),
    ).toBeNull();

    setHaloPastedImageInspectorForTest(async () => ({
      sizeBytes: 4,
      mimeType: "image/png",
      contentDigest: "abcd",
    }));
    expect(isHaloNativePastedImageAvailable("file:///tmp/a.png")).toBe(true);
    expect(isHaloNativePastedImageAvailable("content://media/external/images/42")).toBe(false);
  });
});
