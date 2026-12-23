import { downscalableImageMimeType } from "@t3tools/client-runtime/image-attachment-size";
import {
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";

import { fitComposerImageFile, renderPhotoFile } from "./composerImageFit";

export interface NativePastedImageInspection {
  readonly sizeBytes: number;
  readonly mimeType?: string | null;
  readonly contentDigest?: string | null;
}

export interface HaloPastedImageNativeModule {
  readonly inspectPastedImage?: (
    uri: string,
    computeDigest: boolean,
  ) => Promise<NativePastedImageInspection>;
}

let cachedNativeInspector:
  | ((uri: string, computeDigest: boolean) => Promise<NativePastedImageInspection>)
  | null
  | undefined;

function resolveNativeInspector():
  | ((uri: string, computeDigest: boolean) => Promise<NativePastedImageInspection>)
  | null {
  if (cachedNativeInspector !== undefined) return cachedNativeInspector;
  cachedNativeInspector = null;
  try {
    const { Platform } = require("react-native") as typeof import("react-native");
    if (Platform.OS !== "ios") return null;
    const expo = require("expo") as typeof import("expo");
    const module =
      expo.requireOptionalNativeModule<HaloPastedImageNativeModule>("HaloNativeControls");
    if (typeof module?.inspectPastedImage === "function") {
      const fn = module.inspectPastedImage.bind(module);
      cachedNativeInspector = fn;
    }
  } catch {
    cachedNativeInspector = null;
  }
  return cachedNativeInspector;
}

/** Test hook to inject or clear a mock native inspector. */
export function setHaloPastedImageInspectorForTest(
  inspector:
    | ((uri: string, computeDigest: boolean) => Promise<NativePastedImageInspection>)
    | null
    | undefined,
): void {
  cachedNativeInspector = inspector;
}

export function isHaloNativePastedImageAvailable(uri: string): boolean {
  return uri.startsWith("file:") && resolveNativeInspector() !== null;
}

export interface PreparedNativePastedImage {
  readonly kind: "ready";
  readonly sourceUri: string;
  readonly sourceMimeType: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly contentDigest: string;
  readonly temporaryUris: ReadonlyArray<string>;
}

export interface RejectedNativePastedImage {
  readonly kind: "oversized" | "unreadable";
  readonly temporaryUris: ReadonlyArray<string>;
}

export type NativePastedImageResult = PreparedNativePastedImage | RejectedNativePastedImage;

/**
 * Prepares a single pasted `file:` image using native header inspection, file-based resize/JPEG
 * conversion (`fitComposerImageFile`/`renderPhotoFile`), and native streaming Base64-SHA256 digest
 * so full image Base64 strings never cross the JS bridge.
 */
export async function prepareNativePastedImage(input: {
  readonly uri: string;
  readonly reportedMimeType: string | undefined;
  readonly fallbackMimeType: string;
  readonly isPreviewCopy: boolean;
  readonly resizeImages?: boolean | undefined;
  readonly temporaryUris?: string[] | undefined;
  readonly inspect?:
    | ((uri: string, computeDigest: boolean) => Promise<NativePastedImageInspection>)
    | undefined;
  readonly fitImageFile?: typeof fitComposerImageFile | undefined;
  readonly renderImageFile?: typeof renderPhotoFile | undefined;
}): Promise<NativePastedImageResult | null> {
  const inspect =
    input.inspect ?? (input.uri.startsWith("file:") ? resolveNativeInspector() : null);
  if (inspect === null) return null;

  const fitImageFile = input.fitImageFile ?? fitComposerImageFile;
  const renderImageFile = input.renderImageFile ?? renderPhotoFile;
  const temporaryUris = input.temporaryUris ?? [];
  const headerInfo = await inspect(input.uri, false);

  const sourceMimeType = input.isPreviewCopy
    ? (headerInfo.mimeType ?? "image/*")
    : input.reportedMimeType?.startsWith("image/")
      ? input.reportedMimeType
      : input.fallbackMimeType;

  let mimeType = isProviderSendTurnSupportedImageMimeType(sourceMimeType)
    ? sourceMimeType
    : "image/jpeg";

  let sourceUri = input.uri;
  let sizeBytes = headerInfo.sizeBytes;

  if (mimeType !== sourceMimeType) {
    const converted = await renderImageFile(input.uri, "jpeg", { resize: input.resizeImages });
    temporaryUris.push(converted.uri);
    sourceUri = converted.uri;
    sizeBytes = converted.sizeBytes;
  } else {
    const downscalable = downscalableImageMimeType(mimeType);
    if (sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      if (downscalable !== null) {
        try {
          const scaled = await renderImageFile(
            input.uri,
            downscalable === "image/png" ? "png" : "jpeg",
            { resize: input.resizeImages },
          );
          temporaryUris.push(scaled.uri);
          sourceUri = scaled.uri;
          sizeBytes = scaled.sizeBytes;
        } catch (error) {
          console.warn("[composer-images] could not scale an oversized image", error);
        }
      }
    } else if (input.resizeImages !== false && downscalable !== null) {
      try {
        const fitted = await fitImageFile({
          uri: input.uri,
          mimeType,
          resize: input.resizeImages,
        });
        if (fitted !== null) {
          temporaryUris.push(fitted.uri);
          sourceUri = fitted.uri;
          sizeBytes = fitted.sizeBytes;
        }
      } catch (error) {
        console.warn("[composer-images] could not scale an oversized image", error);
      }
    }

    if (sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      const jpeg = await renderImageFile(input.uri, "jpeg", { resize: input.resizeImages });
      temporaryUris.push(jpeg.uri);
      mimeType = "image/jpeg";
      sourceUri = jpeg.uri;
      sizeBytes = jpeg.sizeBytes;
    }
  }

  if (sizeBytes <= 0) {
    return { kind: "unreadable", temporaryUris };
  }
  if (sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
    return { kind: "oversized", temporaryUris };
  }

  const finalInfo = await inspect(sourceUri, true);
  if (finalInfo.sizeBytes <= 0) {
    return { kind: "unreadable", temporaryUris };
  }
  if (finalInfo.sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
    return { kind: "oversized", temporaryUris };
  }
  if (!finalInfo.contentDigest) {
    return { kind: "unreadable", temporaryUris };
  }

  return {
    kind: "ready",
    sourceUri,
    sourceMimeType,
    mimeType,
    sizeBytes: finalInfo.sizeBytes,
    contentDigest: finalInfo.contentDigest,
    temporaryUris,
  };
}
