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

/// Smooths programmatic end-following jumps of a descendant `UIScrollView` synchronously on the
/// UIKit main thread by applying a decaying `sublayerTransform` to Fabric's `containerView`.
///
/// Running inside the `bounds` KVO callback compensates `setContentOffset:` in the exact same
/// `CATransaction` (no 1-frame sawtooth), leaves `UIScrollView.frame`, scroll indicators, and
/// header scroll-edge effects untouched, and never mutates `UIView.transform` alongside `.frame`.
final class HaloFeedScrollSmootherView: ExpoView {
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

  private weak var observedScrollView: UIScrollView?
  private weak var observedContainerView: UIView?
  private var boundsObservation: NSKeyValueObservation?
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
    MainActor.assumeIsolated {
      removeKeyboardObservers()
      detachScrollView()
    }
  }

  override func didAddSubview(_ subview: UIView) {
    super.didAddSubview(subview)
    attachIfNeeded()
  }

  override func willRemoveSubview(_ subview: UIView) {
    if let scrollView = observedScrollView, scrollView.isDescendant(of: subview) {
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
    guard let (scrollView, containerView) = resolveScrollTarget() else { return }
    if observedScrollView === scrollView && observedContainerView === containerView {
      return
    }
    detachScrollView()
    observedScrollView = scrollView
    observedContainerView = containerView
    lastContentHeight = scrollView.contentSize.height
    lastInsetBottom = scrollView.adjustedContentInset.bottom
    scrollView.panGestureRecognizer.addTarget(self, action: #selector(handleScrollViewPan(_:)))
    boundsObservation = scrollView.observe(\.bounds, options: [.old, .new]) { [weak self] scrollView, change in
      MainActor.assumeIsolated {
        self?.handleBoundsChange(scrollView: scrollView, oldBounds: change.oldValue, newBounds: change.newValue)
      }
    }
  }

  private func detachScrollView() {
    boundsObservation?.invalidate()
    boundsObservation = nil
    if let scrollView = observedScrollView {
      scrollView.panGestureRecognizer.removeTarget(self, action: #selector(handleScrollViewPan(_:)))
    }
    resetGlide()
    observedScrollView = nil
    observedContainerView = nil
    lastContentHeight = 0
    lastInsetBottom = 0
  }

  @objc private func handleScrollViewPan(_ recognizer: UIGestureRecognizer) {
    if recognizer.state == .began || recognizer.state == .changed {
      resetGlide()
    }
  }

  private func handleBoundsChange(scrollView: UIScrollView, oldBounds: CGRect?, newBounds: CGRect?) {
    guard window != nil, let oldBounds, let newBounds else { return }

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

  /// Finds the descendant Fabric `RCTScrollViewComponentView` (just below `NativeScrollViewMarker`)
  /// and returns its `scrollView` and content `containerView`.
  private func resolveScrollTarget() -> (UIScrollView, UIView)? {
    let scrollViewSelector = Selector(("scrollView"))
    let containerViewSelector = Selector(("containerView"))
    var queue: [(UIView, Int)] = subviews.map { ($0, 0) }
    var cursor = 0

    while cursor < queue.count {
      let (candidate, depth) = queue[cursor]
      cursor += 1

      if candidate.responds(to: scrollViewSelector),
         candidate.responds(to: containerViewSelector),
         let scrollView = candidate.perform(scrollViewSelector)?.takeUnretainedValue() as? UIScrollView,
         let containerView = candidate.perform(containerViewSelector)?.takeUnretainedValue() as? UIView
      {
        return (scrollView, containerView)
      }

      if let scrollView = candidate as? UIScrollView, !(candidate is UITextView) {
        if let containerView = fallbackContainerView(for: scrollView) {
          return (scrollView, containerView)
        }
      }

      if depth < 6 {
        for child in candidate.subviews {
          queue.append((child, depth + 1))
        }
      }
    }

    return nil
  }

  private func fallbackContainerView(for scrollView: UIScrollView) -> UIView? {
    for subview in scrollView.subviews {
      let className = NSStringFromClass(type(of: subview))
      if className.contains("ScrollIndicator") || className.hasPrefix("_UI") {
        continue
      }
      return subview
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
