import ExpoModulesCore
import QuartzCore
import UIKit

/// Four dots that pulse, split into a square whose corners swap, gather, and turn into a tilting
/// ring. Core Animation plays precomputed tables, so the app process does no per-frame work.
final class HaloLiveDotsView: ExpoView {
  var color: UIColor = .systemBlue {
    didSet { applyColor() }
  }

  var animating: Bool = false {
    didSet {
      if animating != oldValue { updateAnimations() }
    }
  }

  private let dots: [CALayer] = (0..<4).map { _ in CALayer() }
  private var animatedSize: CGSize = .zero

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = false
    isUserInteractionEnabled = false
    for dot in dots {
      layer.addSublayer(dot)
    }
    applyColor()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateAnimations()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let scale = designScale
    let diameter = HaloLiveDotsMotion.layerDiameter * scale
    for (index, dot) in dots.enumerated() {
      dot.bounds = CGRect(x: 0, y: 0, width: diameter, height: diameter)
      dot.cornerRadius = diameter / 2
      let still = HaloLiveDotsMotion.still[index]
      dot.position = point(still)
      dot.transform = CATransform3DMakeScale(still.scale, still.scale, 1)
    }
    CATransaction.commit()
    if animating && animatedSize != bounds.size { updateAnimations() }
  }

  private var designScale: CGFloat {
    min(bounds.width, bounds.height) / HaloLiveDotsMotion.designBox
  }

  private func point(_ sample: HaloLiveDotsMotion.Sample) -> CGPoint {
    CGPoint(x: bounds.midX + sample.x * designScale, y: bounds.midY + sample.y * designScale)
  }

  private func applyColor() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for dot in dots {
      dot.backgroundColor = color.cgColor
    }
    CATransaction.commit()
  }

  private func updateAnimations() {
    for dot in dots {
      dot.removeAnimation(forKey: Self.animationKey)
    }
    animatedSize = .zero
    guard animating, window != nil, bounds.width > 0, bounds.height > 0 else { return }
    animatedSize = bounds.size

    let period = HaloLiveDotsMotion.period
    // Every indicator shares one phase, so a remount or a second chat doesn't restart the loop.
    let loopStart = floor(CACurrentMediaTime() / period) * period
    let cachedPositions = bounds.origin == .zero
      ? HaloLiveDotsMotion.positionValues(for: bounds.size)
      : nil
    for (index, dot) in dots.enumerated() {
      let position = CAKeyframeAnimation(keyPath: "position")
      position.values = cachedPositions?[index] ?? HaloLiveDotsMotion.table[index].map { NSValue(cgPoint: point($0)) }
      let scale = CAKeyframeAnimation(keyPath: "transform.scale")
      scale.values = HaloLiveDotsMotion.scaleValues[index]
      for animation in [position, scale] {
        animation.keyTimes = HaloLiveDotsMotion.keyTimes
        animation.calculationMode = .linear
        animation.duration = period
      }
      let group = CAAnimationGroup()
      group.animations = [position, scale]
      group.duration = period
      group.repeatCount = .infinity
      group.beginTime = dot.convertTime(loopStart, from: nil)
      group.isRemovedOnCompletion = false
      group.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
      dot.add(group, forKey: Self.animationKey)
    }
  }

  private static let animationKey = "halo-live-dots"
}

/// The motion, in points of an 18pt box around its centre with y down, at 60 frames a second.
enum HaloLiveDotsMotion {
  struct Sample {
    let x: CGFloat
    let y: CGFloat
    /// Diameter over `layerDiameter`.
    let scale: CGFloat
  }

  static let designBox: CGFloat = 18
  static let layerDiameter: CGFloat = 6.9
  static let frameCount = 416
  static let period = Double(frameCount) / 60

  private static let corner: CGFloat = 4.85
  private static let ring: CGFloat = 7
  private static let corners: [(CGFloat, CGFloat)] = [
    (-corner, -corner), (corner, -corner), (corner, corner), (-corner, corner),
  ]
  private static let marks: [Int] = {
    var marks = [0]
    var total = 0
    for duration in [32, 20, 40, 40, 40, 40, 14, 20, 156, 14] {
      total += duration
      marks.append(total)
    }
    return marks
  }()

  static let still: [Sample] = corners.map { sample($0.0, $0.1, 3.7) }

  /// Every second frame, plus the first again to close the loop.
  static let table: [[Sample]] = {
    let frames = Array(stride(from: 0, to: frameCount, by: 2)) + [frameCount]
    let states = frames.map(state)
    return (0..<4).map { dot in states.map { $0[dot] } }
  }()

  static let keyTimes: [NSNumber] = {
    let count = frameCount / 2
    return (0...count).map { NSNumber(value: Double($0) / Double(count)) }
  }()

  /// Size-independent scale keyframes shared by every dot indicator.
  static let scaleValues: [[NSNumber]] = table.map { samples in
    samples.map { NSNumber(value: Double($0.scale)) }
  }

  private struct PositionCacheKey: Hashable {
    let halfWidth: Int
    let halfHeight: Int
  }

  private static let maxPositionCacheEntries = 16
  @MainActor private static var positionValuesCache: [PositionCacheKey: [[NSValue]]] = [:]

  /// Cached position keyframes per quantized indicator size (18pt, 14pt, 13pt, etc.).
  @MainActor
  static func positionValues(for size: CGSize) -> [[NSValue]] {
    let key = PositionCacheKey(
      halfWidth: Int((size.width * 2).rounded()),
      halfHeight: Int((size.height * 2).rounded())
    )
    if let cached = positionValuesCache[key] {
      return cached
    }
    let scale = min(size.width, size.height) / designBox
    let midX = size.width / 2
    let midY = size.height / 2
    let built: [[NSValue]] = table.map { samples in
      samples.map { NSValue(cgPoint: CGPoint(x: midX + $0.x * scale, y: midY + $0.y * scale)) }
    }
    if positionValuesCache.count >= maxPositionCacheEntries {
      positionValuesCache.removeAll(keepingCapacity: true)
    }
    positionValuesCache[key] = built
    return built
  }

  private static func sample(_ x: CGFloat, _ y: CGFloat, _ diameter: CGFloat) -> Sample {
    Sample(x: x, y: y, scale: diameter / layerDiameter)
  }

  private static func clamp(_ u: CGFloat) -> CGFloat { min(1, max(0, u)) }

  private static func ease(_ u: CGFloat, _ k: CGFloat) -> CGFloat {
    let u = clamp(u)
    if u == 0 { return 0 }
    return pow(u, k) / (pow(u, k) + pow(1 - u, k))
  }

  private static func easeOut(_ u: CGFloat) -> CGFloat { 1 - pow(1 - clamp(u), 4) }

  private static func lerp(_ a: CGFloat, _ b: CGFloat, _ u: CGFloat) -> CGFloat { a + (b - a) * u }

  private static func arc(_ u: CGFloat) -> (CGFloat, CGFloat) {
    let s = ease(u, 1.9)
    let q = 1 - s
    let points: [(CGFloat, CGFloat)] = [(-corner, -corner), (-2.95, 0.83), (1.33, 9.3), (corner, corner)]
    let weights = [q * q * q, 3 * q * q * s, 3 * q * s * s, s * s * s]
    var x: CGFloat = 0
    var y: CGFloat = 0
    for (point, weight) in zip(points, weights) {
      x += point.0 * weight
      y += point.1 * weight
    }
    return (x, y)
  }

  private static func orbit(_ dot: Int, _ frame: CGFloat) -> Sample {
    let theta = (120 * CGFloat(dot) + 90) * .pi / 180 + 2 * .pi * frame / 78
    let radius = ring * easeOut(frame / 24)
    let tilt = 4.4 * ease((frame - 30) / 60, 2)
    return sample(
      radius * sin(theta),
      tilt * cos(theta),
      lerp(1.3, 3.05 + 0.75 * cos(theta), easeOut(frame / 16))
    )
  }

  static func state(_ frame: Int) -> [Sample] {
    let f = frame % frameCount
    let phase = marks.indices.dropLast().last { marks[$0] <= f } ?? 0
    let t = CGFloat(f - marks[phase])
    switch phase {
    case 0:
      let d = t < 20
        ? lerp(6.9, 2.5, ease(t / 20, 1.4))
        : lerp(2.5, 5.9, pow((t - 20) / 12, 2))
      return Array(repeating: sample(0, 0, d), count: 4)
    case 1:
      let u = easeOut(t / 14)
      let d = lerp(5.9, 3.7, easeOut(t / 6))
      return corners.map { sample($0.0 * u, $0.1 * u, d) }
    case 2...5:
      let swap = phase - 2
      let (x, y) = arc(t / 40)
      let sign: CGFloat = swap >= 2 ? -1 : 1
      let home = swap >= 2 ? [corners[2], corners[3], corners[0], corners[1]] : corners
      var points = home.map { sample($0.0, $0.1, 3.7) }
      if swap.isMultiple(of: 2) {
        points[0] = sample(sign * x, sign * y, 3.7)
        points[2] = sample(-sign * x, -sign * y, 3.7)
      } else {
        points[0] = sample(-home[0].0, -home[0].1, 3.7)
        points[2] = sample(-home[2].0, -home[2].1, 3.7)
        points[1] = sample(-sign * x, sign * y, 3.7)
        points[3] = sample(sign * x, -sign * y, 3.7)
      }
      return points
    case 6:
      let u = pow(t / 14, 2)
      return corners.map { sample($0.0 * (1 - u), $0.1 * (1 - u), lerp(3.7, 6.9, u * u)) }
    case 7:
      return Array(repeating: sample(0, 0, lerp(6.9, 1.3, ease(t / 20, 1.4))), count: 4)
    case 8:
      return (0..<3).map { orbit($0, t) } + [sample(0, 0, 0)]
    default:
      let u = pow(t / 14, 2)
      return (0..<3).map { dot in
        let ring = orbit(dot, 156 + t)
        return sample(ring.x * (1 - u), ring.y * (1 - u), lerp(ring.scale * layerDiameter, 6.9, u * u))
      } + [sample(0, 0, 0)]
    }
  }
}
