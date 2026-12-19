import ExpoModulesCore
import UIKit

@ExpoModule("HaloNativeControls")
public final class HaloNativeControlsModule: Module {
  public func definition() -> ModuleDefinition {
    Constant("nativeMarkdownPacing") {
      true
    }

    AsyncFunction("inspectPastedImage") { (uri: String, computeDigest: Bool) async throws -> [String: Any] in
      try await Task.detached(priority: .userInitiated) {
        try HaloPastedImage.inspect(uri: uri, computeDigest: computeDigest).toDictionary()
      }.value
    }

    View(HaloSheetFitView.self) {
      ViewName("SheetFit")
      Prop("contentHeight") { (view: HaloSheetFitView, height: Double) in
        view.contentHeight = CGFloat(height)
      }
      Prop("bottomPadding") { (view: HaloSheetFitView, padding: Double?) in
        view.bottomPadding = padding.map { CGFloat($0) } ?? HaloSheetFitView.defaultBottomPadding
      }
    }

    View(HaloFeedScrollSmootherView.self) {
      ViewName("FeedScrollSmoother")
      Prop("enabled") { (view: HaloFeedScrollSmootherView, enabled: Bool) in
        view.smoothingEnabled = enabled
      }
      Prop("armed") { (view: HaloFeedScrollSmootherView, armed: Bool) in
        view.armed = armed
      }
      Prop("maxShift") { (view: HaloFeedScrollSmootherView, maxShift: Double) in
        view.maxShift = CGFloat(maxShift)
      }
      Prop("timeConstantMs") { (view: HaloFeedScrollSmootherView, timeConstantMs: Double) in
        view.timeConstantMs = timeConstantMs
      }
    }

    View(HaloLiveDotsView.self) {
      ViewName("LiveDots")
      Prop("color") { (view: HaloLiveDotsView, color: UIColor?) in
        view.color = color ?? .systemBlue
      }
      Prop("animating") { (view: HaloLiveDotsView, animating: Bool) in
        view.animating = animating
      }
    }
  }
}

/// Sizes an iOS formSheet's custom detent directly to its measured bar and scroll content height.
final class HaloSheetFitView: ExpoView {
  static let defaultBottomPadding: CGFloat = 0
  private static let fallbackBarHeight: CGFloat = 60
  private static let detentIdentifier = UISheetPresentationController.Detent.Identifier("halo-sheet-fit")

  var contentHeight: CGFloat = 0 {
    didSet { updateSheet() }
  }

  var bottomPadding: CGFloat = defaultBottomPadding {
    didSet { updateSheet() }
  }

  private weak var configuredSheet: UISheetPresentationController?
  private var appliedHeight: CGFloat = 0

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // The modal's presentation controller is attached after the content view.
    DispatchQueue.main.async { [weak self] in self?.updateSheet() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    updateSheet()
  }

  private func updateSheet() {
    guard window != nil, contentHeight > 0 else { return }
    var responder: UIResponder? = self
    while let current = responder {
      if let controller = current as? UIViewController,
         controller.presentingViewController != nil,
         let sheet = controller.sheetPresentationController {
        let barHeight = resolvedBarHeight(for: controller, sheet: sheet)
        let targetHeight = barHeight + contentHeight + max(0, bottomPadding)
        let hasDetent = sheet.detents.first?.identifier == Self.detentIdentifier
        guard configuredSheet !== sheet || !hasDetent || abs(appliedHeight - targetHeight) > 1 else {
          return
        }
        configuredSheet = sheet
        appliedHeight = targetHeight
        let identifier = Self.detentIdentifier
        sheet.animateChanges {
          // Custom detent values exclude the bottom safe area, which UIKit adds automatically.
          sheet.detents = [.custom(identifier: identifier) { context in
            min(targetHeight, context.maximumDetentValue)
          }]
          sheet.selectedDetentIdentifier = identifier
          sheet.prefersGrabberVisible = true
          sheet.prefersScrollingExpandsWhenScrolledToEdge = false
        }
        return
      }
      responder = current.next
    }
  }

  private func resolvedBarHeight(
    for controller: UIViewController,
    sheet: UISheetPresentationController
  ) -> CGFloat {
    let navController = (sheet.presentedViewController as? UINavigationController)
      ?? (controller as? UINavigationController)
      ?? controller.navigationController
      ?? sheet.presentedViewController.children.compactMap { $0 as? UINavigationController }.first
    if let navController, !navController.isNavigationBarHidden {
      let barFrame = navController.navigationBar.frame
      if barFrame.height > 0 {
        return max(barFrame.maxY, barFrame.height)
      }
    }
    return Self.fallbackBarHeight
  }
}
