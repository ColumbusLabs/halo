import CryptoKit
import Foundation

enum HaloPastedImageError: LocalizedError {
  case invalidUri
  case unreadableFile

  var errorDescription: String? {
    switch self {
    case .invalidUri:
      return "Invalid pasted image file URI."
    case .unreadableFile:
      return "Could not read pasted image file."
    }
  }
}

struct HaloPastedImageMetadata {
  let sizeBytes: Int
  let mimeType: String?
  let contentDigest: String?

  func toDictionary() -> [String: Any] {
    var dict: [String: Any] = [
      "sizeBytes": sizeBytes,
    ]
    if let mimeType {
      dict["mimeType"] = mimeType
    }
    if let contentDigest {
      dict["contentDigest"] = contentDigest
    }
    return dict
  }
}

/// Inspects pasted image files off the JS/main thread using bounded reads.
/// Computes the exact SHA-256 of the file's Base64 encoding by streaming on
/// multiple-of-three byte boundaries so multi-megabyte strings never cross the bridge.
enum HaloPastedImage {
  /// 48 KiB (16,384 * 3): exact multiple of 3 bytes for padding-free intermediate Base64 chunks.
  private static let chunkByteSize = 48 * 1024
  private static let headerProbeBytes = 12

  static func inspect(uri: String, computeDigest: Bool) throws -> HaloPastedImageMetadata {
    let url = try resolveFileURL(from: uri)
    guard FileManager.default.isReadableFile(atPath: url.path) else {
      throw HaloPastedImageError.unreadableFile
    }
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }

    if !computeDigest {
      let header = (try handle.read(upToCount: headerProbeBytes)) ?? Data()
      let fileSize: Int
      if let resourceSize = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize {
        fileSize = resourceSize
      } else {
        fileSize = Int(try handle.seekToEnd())
      }
      return HaloPastedImageMetadata(
        sizeBytes: max(0, fileSize),
        mimeType: imageMimeType(fromHeader: header),
        contentDigest: nil
      )
    }

    var header = Data()
    header.reserveCapacity(headerProbeBytes)
    var carry = Data()
    carry.reserveCapacity(2)
    var totalBytes = 0
    var hasher = SHA256()

    while true {
      let chunk = try autoreleasepool { () -> Data in
        (try handle.read(upToCount: chunkByteSize)) ?? Data()
      }
      if chunk.isEmpty {
        break
      }
      if header.count < headerProbeBytes {
        let needed = headerProbeBytes - header.count
        header.append(chunk.prefix(needed))
      }
      totalBytes += chunk.count

      autoreleasepool {
        if carry.isEmpty && chunk.count % 3 == 0 {
          hasher.update(data: chunk.base64EncodedData())
          return
        }
        var buffer = Data(capacity: carry.count + chunk.count)
        if !carry.isEmpty {
          buffer.append(carry)
          carry.removeAll(keepingCapacity: true)
        }
        buffer.append(chunk)
        let remainder = buffer.count % 3
        let encodableCount = buffer.count - remainder
        if encodableCount > 0 {
          hasher.update(data: buffer.prefix(encodableCount).base64EncodedData())
        }
        if remainder > 0 {
          carry.append(buffer.suffix(remainder))
        }
      }
    }

    if !carry.isEmpty {
      hasher.update(data: carry.base64EncodedData())
    }

    let digest = hasher.finalize()
    let hexDigest = digest.map { String(format: "%02x", $0) }.joined()
    return HaloPastedImageMetadata(
      sizeBytes: totalBytes,
      mimeType: imageMimeType(fromHeader: header),
      contentDigest: hexDigest
    )
  }

  /// Mirrors `imageMimeTypeFromBytes` in `packages/shared/src/image.ts`.
  static func imageMimeType(fromHeader data: Data) -> String? {
    let bytes = [UInt8](data)
    if bytes.count >= 8,
       bytes[0] == 0x89, bytes[1] == 0x50, bytes[2] == 0x4E, bytes[3] == 0x47,
       bytes[4] == 0x0D, bytes[5] == 0x0A, bytes[6] == 0x1A, bytes[7] == 0x0A {
      return "image/png"
    }
    if bytes.count >= 3, bytes[0] == 0xFF, bytes[1] == 0xD8, bytes[2] == 0xFF {
      return "image/jpeg"
    }
    if bytes.count >= 6,
       bytes[0] == 0x47, bytes[1] == 0x49, bytes[2] == 0x46, bytes[3] == 0x38,
       (bytes[4] == 0x37 || bytes[4] == 0x39), bytes[5] == 0x61 {
      return "image/gif"
    }
    if bytes.count >= 12,
       bytes[0] == 0x52, bytes[1] == 0x49, bytes[2] == 0x46, bytes[3] == 0x46,
       bytes[8] == 0x57, bytes[9] == 0x45, bytes[10] == 0x42, bytes[11] == 0x50 {
      return "image/webp"
    }
    return nil
  }

  private static func resolveFileURL(from uri: String) throws -> URL {
    if let url = URL(string: uri), url.isFileURL {
      return url
    }
    if uri.hasPrefix("/") {
      return URL(fileURLWithPath: uri)
    }
    throw HaloPastedImageError.invalidUri
  }
}
