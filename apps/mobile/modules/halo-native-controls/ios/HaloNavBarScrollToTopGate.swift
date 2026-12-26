import ExpoModulesCore
import UIKit.UIGestureRecognizerSubclass

/// Suppresses UIKit's status-bar scroll-to-top while a touch lands inside a UINavigationBar
/// (such as a React custom header item) without blocking intentional taps on the status bar.
final class HaloNavBarScrollToTopGate: UIGestureRecognizer, UIGestureRecognizerDelegate {
  private struct WeakScrollView {
    weak var value: UIScrollView?
  }

  private static let releaseRestoreDelay: TimeInterval = 0.18
  private static let safetyRestoreDelay: TimeInterval = 0.6
  private static let headerItemWrapperClass: AnyClass? = NSClassFromString("RNSStackHeaderItemWrapperView")
  private static let headerItemComponentClass: AnyClass? = NSClassFromString("RNSStackHeaderItemComponentView")
  private static let headerSubviewClass: AnyClass? = NSClassFromString("RNSScreenStackHeaderSubview")

  private var suppressedScrollViews: [WeakScrollView] = []
  private var restoreWorkItem: DispatchWorkItem?

  static func install(in window: UIWindow) {
    guard !(window.gestureRecognizers ?? []).contains(where: { $0 is HaloNavBarScrollToTopGate }) else {
      return
    }
    window.addGestureRecognizer(HaloNavBarScrollToTopGate())
  }

  private init() {
    super.init(target: nil, action: nil)
    delaysTouchesEnded = false
    cancelsTouchesInView = false
    delegate = self
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }

  // Runs synchronously before UIKit delivers touches to recognizers or the status-bar handler,
  // so disabling scrollsToTop here prevents the bar tap from scrolling the feed underneath.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive event: UIEvent) -> Bool {
    guard let window = view as? UIWindow, let touches = event.allTouches else {
      return false
    }

    var beganInNavBar = false
    for touch in touches where touch.phase == .began {
      if shouldSuppressScrollToTop(for: touch, in: window) {
        beganInNavBar = true
        break
      }
    }

    if beganInNavBar {
      suppressScrollToTop(in: window)
      return true
    }

    if !suppressedScrollViews.isEmpty {
      let hasTerminalTouch = touches.contains { $0.phase == .ended || $0.phase == .cancelled }
      let hasActiveTouch = touches.contains {
        $0.phase == .began || $0.phase == .moved || $0.phase == .stationary
      }
      if hasTerminalTouch && !hasActiveTouch {
        scheduleRestore(after: Self.releaseRestoreDelay)
      }
      return true
    }

    return false
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesEnded(touches, with: event)
    handleTouchCompletion(with: event)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesCancelled(touches, with: event)
    handleTouchCompletion(with: event)
  }

  private func handleTouchCompletion(with event: UIEvent) {
    let hasActiveTouch = (event.allTouches ?? []).contains {
      $0.phase == .began || $0.phase == .moved || $0.phase == .stationary
    }
    if !hasActiveTouch {
      if !suppressedScrollViews.isEmpty {
        scheduleRestore(after: Self.releaseRestoreDelay)
      }
      state = .failed
    }
  }

  private func shouldSuppressScrollToTop(for touch: UITouch, in window: UIWindow) -> Bool {
    var insideNavBar = false
    var insideCustomHeaderItem = false
    var current = touch.view
    while let candidate = current {
      if candidate is UINavigationBar {
        insideNavBar = true
        break
      }
      if let wrapperClass = Self.headerItemWrapperClass, candidate.isKind(of: wrapperClass) {
        insideCustomHeaderItem = true
      } else if let componentClass = Self.headerItemComponentClass, candidate.isKind(of: componentClass) {
        insideCustomHeaderItem = true
      } else if let subviewClass = Self.headerSubviewClass, candidate.isKind(of: subviewClass) {
        insideCustomHeaderItem = true
      }
      current = candidate.superview
    }
    guard insideNavBar else { return false }
    if insideCustomHeaderItem {
      return true
    }
    let statusBarFrameHeight = window.windowScene?.statusBarManager?.statusBarFrame.height ?? 0
    let statusBarHeight = statusBarFrameHeight > 0 ? statusBarFrameHeight : window.safeAreaInsets.top
    return touch.location(in: window).y >= statusBarHeight
  }

  private func suppressScrollToTop(in window: UIWindow) {
    restoreWorkItem?.cancel()
    restoreWorkItem = nil

    suppressedScrollViews.removeAll { $0.value == nil }
    var tracked = Set(suppressedScrollViews.compactMap { $0.value.map(ObjectIdentifier.init) })
    collectScrollViews(in: window) { scrollView in
      guard scrollView.scrollsToTop else { return }
      if tracked.insert(ObjectIdentifier(scrollView)).inserted {
        suppressedScrollViews.append(WeakScrollView(value: scrollView))
      }
      scrollView.scrollsToTop = false
    }

    if !suppressedScrollViews.isEmpty {
      scheduleRestore(after: Self.safetyRestoreDelay)
    }
  }

  private func collectScrollViews(in root: UIView, visit: (UIScrollView) -> Void) {
    guard !root.isHidden, root.alpha > 0.01 else { return }
    if let scrollView = root as? UIScrollView {
      visit(scrollView)
    }
    for subview in root.subviews {
      collectScrollViews(in: subview, visit: visit)
    }
  }

  private func scheduleRestore(after delay: TimeInterval) {
    restoreWorkItem?.cancel()
    let workItem = DispatchWorkItem { [weak self] in
      self?.restoreSuppressedScrollViews()
    }
    restoreWorkItem = workItem
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: workItem)
  }

  private func restoreSuppressedScrollViews() {
    restoreWorkItem = nil
    let entries = suppressedScrollViews
    suppressedScrollViews.removeAll()
    for entry in entries {
      guard let scrollView = entry.value, Self.canRestoreScrollsToTop(scrollView) else {
        continue
      }
      scrollView.scrollsToTop = true
    }
  }

  private static func canRestoreScrollsToTop(_ scrollView: UIScrollView) -> Bool {
    guard scrollView.window != nil else { return false }
    guard let controller = owningViewController(for: scrollView) else { return false }
    if controller.presentedViewController != nil {
      return false
    }
    if let navigationController = controller.navigationController {
      return navigationController.topViewController === controller
    }
    return true
  }

  private static func owningViewController(for view: UIView) -> UIViewController? {
    var responder: UIResponder? = view.next
    while let current = responder {
      if let controller = current as? UIViewController {
        return controller
      }
      responder = current.next
    }
    return nil
  }
}

public final class HaloNavBarScrollToTopGateSubscriber: ExpoAppDelegateSubscriber {
  public func subscriberDidRegister() {
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(windowDidBecomeVisible(_:)),
      name: UIWindow.didBecomeVisibleNotification,
      object: nil
    )
    for case let windowScene as UIWindowScene in UIApplication.shared.connectedScenes {
      for window in windowScene.windows where !window.isHidden {
        HaloNavBarScrollToTopGate.install(in: window)
      }
    }
  }

  @objc private func windowDidBecomeVisible(_ notification: Notification) {
    guard let window = notification.object as? UIWindow else { return }
    HaloNavBarScrollToTopGate.install(in: window)
  }
}
