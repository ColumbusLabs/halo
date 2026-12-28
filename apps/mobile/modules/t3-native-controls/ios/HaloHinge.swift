import UIKit

/// Whether a UIKit hinge update describes a real fold. iPhone 17 Pro Max was laid out as an iPhone
/// Duo, which put the chat list's notices behind the tab bar.
enum HaloHinge {
  // The first folding iPhone is iPhone19,4, so earlier hardware never has a hinge.
  private static let firstFoldingGeneration = 19

  private static let hardwareCanFold: Bool = {
    guard let generation = generation(ofModel: modelIdentifier()) else { return true }
    return generation >= firstFoldingGeneration
  }()

  #if canImport(UIKit, _version: 9127.0.85)
  @available(iOS 27.1, *)
  static func isReal(_ hinge: UIHinge?) -> Bool {
    guard let hinge, hinge.status != .unknown else { return false }
    return hardwareCanFold
  }
  #endif

  /// "iPhone18,2" is generation 18; nil for anything that isn't an iPhone.
  static func generation(ofModel identifier: String) -> Int? {
    guard identifier.hasPrefix("iPhone") else { return nil }
    return Int(identifier.dropFirst("iPhone".count).prefix(while: \.isNumber))
  }

  private static func modelIdentifier() -> String {
    if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] {
      return simulated
    }
    var info = utsname()
    uname(&info)
    return withUnsafeBytes(of: &info.machine) { bytes in
      String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
    }
  }
}
