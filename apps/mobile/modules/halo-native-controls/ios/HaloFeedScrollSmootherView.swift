import ExpoModulesCore
import QuartzCore
import UIKit

/// Weak target for `CADisplayLink` so an active link never retains its owning view.
private final class HaloDisplayLinkProxy: NSObject {
  weak var owner: HaloFeedScrollSmootherView?

  init(owner: HaloFeedScrollSmootherView) {
    self.owner = owner
  }

  @MainActor
  @objc func tick(_ link: CADisplayLink) {
    owner?.handleDisplayLink(link)
  }
}

/// Smooths programmatic end-following jumps of the descendant Fabric scroll view synchronously on
/// the UIKit main thread by applying a decaying `sublayerTransform` to its `containerView`.
///
/// It listens through RN's `addScrollListener:`, whose `scrollViewDidScroll:` runs inside
/// `setContentOffset:`, so the compensation lands in the same `CATransaction` (no 1-frame sawtooth).
/// Never KVO-observe the RN scroll view: in build 19 that corrupted memory and crashed on send.
final class HaloFeedScrollSmootherView: ExpoView, UIScrollViewDelegate {
  var smoothingEnabled: Bool = true {
    didSet {
      if !smoothingEnabled {
        resetGlide()
      }
    }
  }

  var armed: Bool = false

  var maxShift: CGFloat = 240

  var timeConstantMs: Double = 95

  private static let startEndTolerance: CGFloat = 4.0
  private static let settleEpsilon: CGFloat = 0.25
  private static let maxFrameStepSeconds: Double = 1.0 / 60.0
  private static let keyboardMovingSafetySeconds: TimeInterval = 0.65

  private static let scrollComponentClass: AnyClass? = NSClassFromString("RCTScrollViewComponentView")
  private static let addScrollListenerSelector = NSSelectorFromString("addScrollListener:")
  private static let removeScrollListenerSelector = NSSelectorFromString("removeScrollListener:")

  private weak var observedScrollComponent: UIView?
  private weak var observedScrollView: UIScrollView?
  private weak var observedContainerView: UIView?
  private var lastBounds: CGRect = .zero
  private var displayLink: CADisplayLink?
  private var lastFrameTimestamp: CFTimeInterval = 0
  private var glideOffset: CGFloat = 0
  private var lastContentHeight: CGFloat = 0
  private var lastInsetBottom: CGFloat = 0
  private var isKeyboardMoving: Bool = false
  private var keyboardSafetyWorkItem: DispatchWorkItem?
  private var keyboardObservers: [NSObjectProtocol] = []

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    installKeyboardObservers()
  }

  deinit {
    // RN's listener table is weak; handing a deallocating self back to it is unsafe.
    MainActor.assumeIsolated {
      removeKeyboardObservers()
      resetGlide()
    }
  }

  override func didAddSubview(_ subview: UIView) {
    super.didAddSubview(subview)
    attachIfNeeded()
  }

  override func willRemoveSubview(_ subview: UIView) {
    if let component = observedScrollComponent, component.isDescendant(of: subview) {
      detachScrollView()
    }
    super.willRemoveSubview(subview)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      detachScrollView()
    } else {
      attachIfNeeded()
      DispatchQueue.main.async { [weak self] in
        self?.attachIfNeeded()
      }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    attachIfNeeded()
  }

  private func attachIfNeeded() {
    guard window != nil else { return }
    if let component = observedScrollComponent,
       let scrollView = observedScrollView,
       let containerView = observedContainerView,
       component.isDescendant(of: self),
       scrollView.isDescendant(of: component),
       containerView.isDescendant(of: scrollView)
    {
      return
    }
    guard let target = resolveScrollTarget() else { return }
    if observedScrollComponent === target.component
      && observedScrollView === target.scrollView
      && observedContainerView === target.containerView
    {
      return
    }
    detachScrollView()
    observedScrollComponent = target.component
    observedScrollView = target.scrollView
    observedContainerView = target.containerView
    lastBounds = target.scrollView.bounds
    lastContentHeight = target.scrollView.contentSize.height
    lastInsetBottom = target.scrollView.adjustedContentInset.bottom
    _ = target.component.perform(Self.addScrollListenerSelector, with: self)
  }

  private func detachScrollView() {
    if let component = observedScrollComponent {
      _ = component.perform(Self.removeScrollListenerSelector, with: self)
    }
    resetGlide()
    observedScrollComponent = nil
    observedScrollView = nil
    observedContainerView = nil
    lastBounds = .zero
    lastContentHeight = 0
    lastInsetBottom = 0
  }

  func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    resetGlide()
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    // A recycled scroll component keeps our listener. Detach after this callback: the splitter is
    // still enumerating its delegates.
    guard scrollView === observedScrollView,
          let component = observedScrollComponent,
          component.isDescendant(of: self)
    else {
      DispatchQueue.main.async { [weak self] in
        guard let self, let component = self.observedScrollComponent, !component.isDescendant(of: self) else { return }
        self.detachScrollView()
      }
      return
    }
    let oldBounds = lastBounds
    let newBounds = scrollView.bounds
    lastBounds = newBounds
    handleBoundsChange(scrollView: scrollView, oldBounds: oldBounds, newBounds: newBounds)
  }

  private func handleBoundsChange(scrollView: UIScrollView, oldBounds: CGRect, newBounds: CGRect) {
    guard window != nil else { return }

    let contentHeight = scrollView.contentSize.height
    let insetBottom = scrollView.adjustedContentInset.bottom
    let previousContentHeight = lastContentHeight
    let previousInsetBottom = lastInsetBottom
    lastContentHeight = contentHeight
    lastInsetBottom = insetBottom

    // Viewport resizes (rotation, keyboard layout, split resize) are not end-follow snaps.
    if abs(oldBounds.size.height - newBounds.size.height) > 0.5
      || abs(oldBounds.size.width - newBounds.size.width) > 0.5
    {
      return
    }

    if !smoothingEnabled {
      if glideOffset != 0 {
        resetGlide()
      }
      return
    }

    if scrollView.isTracking || scrollView.isDragging || scrollView.isDecelerating {
      if glideOffset != 0 {
        resetGlide()
      }
      return
    }

    guard armed, !isKeyboardMoving else { return }

    let moved = newBounds.origin.y - oldBounds.origin.y
    guard moved != 0, abs(moved) <= maxShift else { return }

    let viewportHeight = newBounds.size.height
    let endOffset = contentHeight + insetBottom - viewportHeight
    let previousEndOffset = previousContentHeight + previousInsetBottom - viewportHeight

    if moved > 0 {
      // Start a new glide only when anchored at the end (tight tolerance), so MVCP corrections and
      // open settling scrolls above the end never trigger false glides. Once gliding, widen the
      // band to `maxShift` so rapid multi-line bursts keep gliding seamlessly.
      let nearEndToStart =
        newBounds.origin.y >= endOffset - Self.startEndTolerance
        || oldBounds.origin.y >= previousEndOffset - Self.startEndTolerance
      let nearEnd = glideOffset > 0
        ? newBounds.origin.y >= endOffset - maxShift
        : nearEndToStart
      guard nearEnd else { return }
      glideOffset = min(glideOffset + moved, maxShift)
    } else {
      // Negative moves only cancel an active positive glide (e.g., anchoredEndSpace shrinking
      // after a line grew while a sent prompt holds the top); never drag past the list's offset.
      guard glideOffset > 0 else { return }
      glideOffset = max(glideOffset + moved, 0)
    }

    applyGlideTransform()
    if glideOffset > 0 {
      startDisplayLinkIfNeeded()
    } else {
      stopDisplayLink()
    }
  }

  private func startDisplayLinkIfNeeded() {
    guard displayLink == nil else { return }
    let proxy = HaloDisplayLinkProxy(owner: self)
    let link = CADisplayLink(target: proxy, selector: #selector(HaloDisplayLinkProxy.tick(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
    lastFrameTimestamp = 0
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  private func stopDisplayLink() {
    displayLink?.invalidate()
    displayLink = nil
    lastFrameTimestamp = 0
  }

  fileprivate func handleDisplayLink(_ link: CADisplayLink) {
    guard window != nil,
          smoothingEnabled,
          let scrollView = observedScrollView,
          !scrollView.isTracking,
          !scrollView.isDragging,
          !scrollView.isDecelerating,
          !isKeyboardMoving
    else {
      resetGlide()
      return
    }

    let dt: Double
    if lastFrameTimestamp == 0 {
      dt = 0
    } else {
      dt = min(max(link.timestamp - lastFrameTimestamp, 0), Self.maxFrameStepSeconds)
    }
    lastFrameTimestamp = link.timestamp

    if dt > 0 {
      let tau = max(timeConstantMs, 16) / 1000.0
      let next = glideOffset * CGFloat(exp(-dt / tau))
      glideOffset = abs(next) < Self.settleEpsilon ? 0 : next
      applyGlideTransform()
    }

    if glideOffset == 0 {
      stopDisplayLink()
    }
  }

  private func resetGlide() {
    stopDisplayLink()
    if glideOffset != 0 {
      glideOffset = 0
      applyGlideTransform()
    }
  }

  private func applyGlideTransform() {
    guard let containerView = observedContainerView else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    containerView.layer.sublayerTransform = glideOffset == 0
      ? CATransform3DIdentity
      : CATransform3DMakeTranslation(0, glideOffset, 0)
    CATransaction.commit()
  }

  /// Finds the descendant Fabric `RCTScrollViewComponentView` (just below `NativeScrollViewMarker`).
  /// Reads its declared object properties through KVC rather than probing unknown views.
  private func resolveScrollTarget() -> (component: UIView, scrollView: UIScrollView, containerView: UIView)? {
    guard let componentClass = Self.scrollComponentClass else { return nil }
    var queue: [(UIView, Int)] = subviews.map { ($0, 0) }
    var cursor = 0

    while cursor < queue.count {
      let (candidate, depth) = queue[cursor]
      cursor += 1

      if candidate.isKind(of: componentClass) {
        guard candidate.responds(to: Self.addScrollListenerSelector),
              let scrollView = candidate.value(forKey: "scrollView") as? UIScrollView,
              let containerView = candidate.value(forKey: "containerView") as? UIView
        else { return nil }
        return (candidate, scrollView, containerView)
      }

      if depth < 3 {
        for child in candidate.subviews {
          queue.append((child, depth + 1))
        }
      }
    }

    return nil
  }

  private func installKeyboardObservers() {
    let center = NotificationCenter.default
    let willNames: [Notification.Name] = [
      UIResponder.keyboardWillShowNotification,
      UIResponder.keyboardWillHideNotification,
      UIResponder.keyboardWillChangeFrameNotification,
    ]
    let didNames: [Notification.Name] = [
      UIResponder.keyboardDidShowNotification,
      UIResponder.keyboardDidHideNotification,
      UIResponder.keyboardDidChangeFrameNotification,
    ]

    for name in willNames {
      let token = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
        let duration = (notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0
        MainActor.assumeIsolated {
          if duration > 0 {
            self?.markKeyboardMoving(duration: duration)
          }
        }
      }
      keyboardObservers.append(token)
    }

    for name in didNames {
      let token = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated {
          self?.clearKeyboardMoving()
        }
      }
      keyboardObservers.append(token)
    }
  }

  private func removeKeyboardObservers() {
    keyboardSafetyWorkItem?.cancel()
    keyboardSafetyWorkItem = nil
    let center = NotificationCenter.default
    for token in keyboardObservers {
      center.removeObserver(token)
    }
    keyboardObservers.removeAll()
  }

  private func markKeyboardMoving(duration: Double) {
    isKeyboardMoving = true
    resetGlide()
    keyboardSafetyWorkItem?.cancel()
    let workItem = DispatchWorkItem { [weak self] in
      self?.clearKeyboardMoving()
    }
    keyboardSafetyWorkItem = workItem
    DispatchQueue.main.asyncAfter(
      deadline: .now() + max(duration + 0.15, Self.keyboardMovingSafetySeconds),
      execute: workItem
    )
  }

  private func clearKeyboardMoving() {
    keyboardSafetyWorkItem?.cancel()
    keyboardSafetyWorkItem = nil
    isKeyboardMoving = false
  }
}
