import AVFoundation
import ExpoModulesCore
import ImageIO
import PhotosUI
import UIKit
import UniformTypeIdentifiers

struct OpenOptions: Record {
  /** Tells this opening's events apart from an earlier one's still loading. */
  @Field var session: Int = 0
  @Field var limit: Int = 6
  /** The library photos already attached, shown ticked (iOS 17 and later). */
  @Field var selected: [String] = []
}

/**
 * The system Photos picker (PHPickerViewController) in a half sheet, as Messages shows it. It runs out of process, so the app needs no
 * photo-library permission and sees only what is picked. On iOS 17 and later each tap reaches the app at once (continuous selection):
 * `onPick` when a photo is ticked, `onRemove` when it is unticked, `onLoad` when its file is ready to upload (or failed). `open`
 * resolves when the sheet goes. Before iOS 17 the picker has its Add button and reports the batch when it closes. `takePhoto` opens the
 * system camera (the one permission the composer asks for).
 */
public final class PhotoPickerModule: Module {
  private var session: PickerSession?
  private var camera: CameraSession?

  public func definition() -> ModuleDefinition {
    Name("DorksPhotoPicker")
    Events("onPick", "onRemove", "onLoad", "onHeight", "onAction")

    Function("close") {
      DispatchQueue.main.async {
        self.session?.dismiss()
      }
    }

    AsyncFunction("open") { (options: OpenOptions, promise: Promise) in
      guard let presenter = self.appContext?.utilities?.currentViewController() else {
        return promise.reject("ERR_PHOTO_PICKER", "There is no screen to show the photo picker on.")
      }
      let startSession = {
        let id = options.session
        let session = PickerSession(
          limit: options.limit,
          selected: options.selected,
          send: { [weak self] name, body in
            var body = body
            body["session"] = id
            self?.sendEvent(name, body)
          },
          done: { [weak self] in
            if self?.session?.matches(id: id) == true {
              self?.session = nil
            }
            promise.resolve()
          },
          sessionId: id
        )
        self.session = session
        session.present(from: presenter)
      }
      if let existing = self.session {
        existing.dismiss {
          startSession()
        }
      } else {
        startSession()
      }
    }
    .runOnQueue(.main)

    /** The system camera, for one photo: resolves it as JPEG ({ uri, mime, name, width, height }), or null when cancelled. */
    AsyncFunction("takePhoto") { (promise: Promise) in
      guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
        return promise.reject("ERR_NO_CAMERA", "This device has no camera.")
      }
      let start: () -> Void = {
        guard let presenter = self.appContext?.utilities?.currentViewController() else {
          return promise.reject("ERR_PHOTO_PICKER", "There is no screen to show the camera on.")
        }
        let camera = CameraSession { [weak self] result in
          self?.camera = nil
          switch result {
          case .success(let photo): promise.resolve(photo as Any?)
          case .failure(let error): promise.reject("ERR_CAMERA", error.localizedDescription)
          }
        }
        self.camera = camera
        camera.present(from: presenter)
      }
      switch AVCaptureDevice.authorizationStatus(for: .video) {
      case .authorized: start()
      case .notDetermined:
        AVCaptureDevice.requestAccess(for: .video) { granted in
          DispatchQueue.main.async {
            if granted { start() } else { promise.reject("ERR_CAMERA_DENIED", "Allow Dorks to use the camera in Settings to take a photo.") }
          }
        }
      default: promise.reject("ERR_CAMERA_DENIED", "Allow Dorks to use the camera in Settings to take a photo.")
      }
    }
    .runOnQueue(.main)
  }
}

/** The system camera (UIImagePickerController); the shot is written upright as JPEG, without its metadata. */
final class CameraSession: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
  private let done: (Result<[String: Any]?, Error>) -> Void

  init(done: @escaping (Result<[String: Any]?, Error>) -> Void) {
    self.done = done
  }

  func present(from presenter: UIViewController) {
    let picker = UIImagePickerController()
    picker.sourceType = .camera
    picker.mediaTypes = [UTType.image.identifier]
    picker.cameraCaptureMode = .photo
    picker.delegate = self
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    presenter.present(picker, animated: true)
  }

  func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
    picker.dismiss(animated: true)
    guard let image = info[.originalImage] as? UIImage else {
      return done(.failure(Uploadable.Failure(errorDescription: "The camera returned no photo.")))
    }
    let done = self.done
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        let photo = try Uploadable.jpeg(from: image)
        let name = "Photo.jpg"
        done(.success(["uri": photo.url.absoluteString, "mime": photo.mime, "name": name, "width": photo.width, "height": photo.height]))
      } catch {
        done(.failure(error))
      }
    }
  }

  func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
    picker.dismiss(animated: true)
    done(.success(nil))
  }
}

/**
 * Container view controller for the docked photo tray sheet. Tracks presentation, interactive swipe-down dismissal,
 * and final settle via UIViewControllerTransitionCoordinator + CADisplayLink so the composer stays locked to the
 * top edge of the sheet without lagging behind when the sheet closes.
 */
final class PhotoTrayViewController: UIViewController {
  var expectedHeight: CGFloat = 0
  var onHeightChange: ((CGFloat, Int, Bool, CGFloat) -> Void)?
  var onDidDismiss: (() -> Void)?

  private var displayLink: CADisplayLink?
  private var lastSentInteractive: CGFloat = -1
  private var measuredDetentHeight: CGFloat = 0

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    guard !isBeingDismissed else { return }
    let target = measuredDetentHeight > 0 ? measuredDetentHeight : expectedHeight
    let durationMs: Int
    if let tc = transitionCoordinator, animated {
      durationMs = max(200, min(350, Int((tc.transitionDuration * 1000).rounded())))
    } else {
      durationMs = animated ? 280 : 0
    }
    onHeightChange?(target, durationMs, false, target)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    guard !isBeingDismissed, !isBeingPresented, let window = view.window else { return }
    if #available(iOS 16, *) {
      let keyboardId = UISheetPresentationController.Detent.Identifier("dorks.keyboard")
      if let selected = sheetPresentationController?.selectedDetentIdentifier, selected != keyboardId {
        return
      }
    }
    let frameInWindow = view.convert(view.bounds, to: window)
    let actual = max(0, (window.bounds.height - frameInWindow.minY).rounded())
    guard actual > 120, actual < window.bounds.height - 100 else { return }
    let prev = measuredDetentHeight > 0 ? measuredDetentHeight : expectedHeight
    if abs(actual - prev) > 1 {
      measuredDetentHeight = actual
      onHeightChange?(actual, 0, false, actual)
    } else if measuredDetentHeight == 0 {
      measuredDetentHeight = actual
    }
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    guard isBeingDismissed else { return }
    let full = measuredDetentHeight > 0 ? measuredDetentHeight : expectedHeight
    guard let tc = transitionCoordinator else {
      stopDisplayLink()
      onHeightChange?(0, animated ? 250 : 0, false, full)
      return
    }
    if tc.isInteractive {
      startDisplayLink()
      tc.notifyWhenInteractionChanges { [weak self] context in
        guard let self else { return }
        self.stopDisplayLink()
        let fullH = self.measuredDetentHeight > 0 ? self.measuredDetentHeight : self.expectedHeight
        let remaining = max(140, min(320, Int((context.transitionDuration * (1 - context.percentComplete) * 1000).rounded())))
        if context.isCancelled {
          self.onHeightChange?(fullH, remaining, false, fullH)
        } else {
          self.onHeightChange?(0, remaining, false, fullH)
        }
      }
    } else {
      stopDisplayLink()
      let durationMs = max(180, min(320, Int((tc.transitionDuration * 1000).rounded())))
      onHeightChange?(0, durationMs, false, full)
    }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    stopDisplayLink()
    if isBeingDismissed {
      onDidDismiss?()
    }
  }

  private func startDisplayLink() {
    stopDisplayLink()
    lastSentInteractive = -1
    let link = CADisplayLink(target: self, selector: #selector(trackInteractiveFrame))
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  private func stopDisplayLink() {
    displayLink?.invalidate()
    displayLink = nil
    lastSentInteractive = -1
  }

  @objc private func trackInteractiveFrame() {
    guard let window = view.window else { return }
    let full = measuredDetentHeight > 0 ? measuredDetentHeight : expectedHeight
    let layer = view.layer.presentation() ?? view.layer
    let rectInWindow = layer.convert(layer.bounds, to: window.layer)
    let visible = max(0, min(full, (window.bounds.height - rectInWindow.minY).rounded()))
    if abs(visible - lastSentInteractive) >= 1 {
      lastSentInteractive = visible
      onHeightChange?(visible, 0, true, full)
    }
  }
}

final class PickerSession: NSObject, PHPickerViewControllerDelegate, UISheetPresentationControllerDelegate {
  private let sessionId: Int
  private let limit: Int
  private let selected: [String]
  private let send: (String, [String: Any?]) -> Void
  private let done: () -> Void
  private var known: Set<String>
  private var continuous = false
  private var finished = false
  private var lastHeight: CGFloat = 0
  private var lastInteractive = false
  private var trayHeight: CGFloat = 0
  private weak var host: PhotoTrayViewController?

  init(limit: Int, selected: [String], send: @escaping (String, [String: Any?]) -> Void, done: @escaping () -> Void, sessionId: Int) {
    self.sessionId = sessionId
    self.limit = limit
    self.selected = selected
    self.send = send
    self.done = done
    self.known = []
  }

  func matches(id: Int) -> Bool {
    return self.sessionId == id
  }

  private func emitHeight(_ height: CGFloat, duration: Int, interactive: Bool, fullHeight: CGFloat) {
    if height == lastHeight && !interactive && !lastInteractive {
      return
    }
    lastHeight = height
    lastInteractive = interactive
    send("onHeight", [
      "height": height,
      "duration": duration,
      "interactive": interactive,
      "fullHeight": fullHeight,
    ])
  }

  func present(from presenter: UIViewController) {
    var config = PHPickerConfiguration(photoLibrary: .shared())
    config.filter = .images
    config.selectionLimit = max(1, limit)
    config.preferredAssetRepresentationMode = .current
    if #available(iOS 17, *) {
      continuous = true
      config.selection = .continuous
      config.preselectedAssetIdentifiers = selected
      known = Set(selected)
      // No Cancel or Add: every tap already counts, and a swipe down closes the sheet.
      config.disabledCapabilities = [.selectionActions]
    } else {
      config.selection = .ordered
    }
    let picker = PHPickerViewController(configuration: config)
    picker.delegate = self
    // Combined attachment dock: compact native Camera action card on top + embedded Photos picker directly underneath.
    let sheet = PhotoTrayViewController()
    sheet.view.backgroundColor = .systemBackground

    let cameraBtn = UIButton(type: .system)
    var btnConfig = UIButton.Configuration.filled()
    btnConfig.image = UIImage(systemName: "camera.fill")
    btnConfig.title = "Camera"
    btnConfig.imagePadding = 8
    btnConfig.baseBackgroundColor = .secondarySystemBackground
    btnConfig.baseForegroundColor = .label
    btnConfig.cornerStyle = .medium
    btnConfig.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16)
    cameraBtn.configuration = btnConfig
    cameraBtn.translatesAutoresizingMaskIntoConstraints = false
    cameraBtn.addTarget(self, action: #selector(handleCameraTap), for: .touchUpInside)

    sheet.view.addSubview(cameraBtn)
    sheet.addChild(picker)
    sheet.view.addSubview(picker.view)
    picker.view.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      cameraBtn.topAnchor.constraint(equalTo: sheet.view.topAnchor, constant: 20),
      cameraBtn.leadingAnchor.constraint(equalTo: sheet.view.leadingAnchor, constant: 16),
      cameraBtn.trailingAnchor.constraint(equalTo: sheet.view.trailingAnchor, constant: -16),
      cameraBtn.heightAnchor.constraint(equalToConstant: 44),
      picker.view.topAnchor.constraint(equalTo: cameraBtn.bottomAnchor, constant: 8),
      picker.view.bottomAnchor.constraint(equalTo: sheet.view.bottomAnchor),
      picker.view.leadingAnchor.constraint(equalTo: sheet.view.leadingAnchor),
      picker.view.trailingAnchor.constraint(equalTo: sheet.view.trailingAnchor),
    ])
    picker.didMove(toParent: sheet)
    sheet.modalPresentationStyle = .pageSheet
    let bottomInset = presenter.view.safeAreaInsets.bottom
    let visualHeight = min(350, max(280, (presenter.view.bounds.height * 0.41).rounded()))
    trayHeight = visualHeight
    sheet.expectedHeight = visualHeight
    sheet.onHeightChange = { [weak self] h, duration, interactive, full in
      guard let self, !self.finished else { return }
      self.trayHeight = full
      self.emitHeight(h, duration: duration, interactive: interactive, fullHeight: full)
    }
    sheet.onDidDismiss = { [weak self] in
      self?.finish()
    }
    if let presentation = sheet.sheetPresentationController {
      if #available(iOS 16, *) {
        let keyboardId = UISheetPresentationController.Detent.Identifier("dorks.keyboard")
        let detentHeight = max(220, visualHeight - bottomInset)
        let keyboardDetent = UISheetPresentationController.Detent.custom(identifier: keyboardId) { _ in detentHeight }
        presentation.detents = [keyboardDetent, .large()]
        presentation.selectedDetentIdentifier = keyboardId
        presentation.largestUndimmedDetentIdentifier = keyboardId
        presentation.prefersScrollingExpandsWhenScrolledToEdge = false
        presentation.preferredCornerRadius = 24
      } else {
        presentation.detents = [.medium(), .large()]
      }
      presentation.prefersGrabberVisible = true
      presentation.delegate = self
    }
    host = sheet
    // Announce the photo tray height before resigning the keyboard so the composer hands off seamlessly with zero tab flicker.
    emitHeight(visualHeight, duration: 280, interactive: false, fullHeight: visualHeight)
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    presenter.present(sheet, animated: true)
  }

  @objc private func handleCameraTap() {
    guard !finished else { return }
    dismiss { [weak self] in
      self?.send("onAction", ["action": "camera"])
    }
  }

  func dismiss(completion: (() -> Void)? = nil) {
    guard !finished else {
      completion?()
      return
    }
    if let host, host.presentingViewController != nil {
      host.dismiss(animated: true) { [weak self] in
        self?.finish()
        completion?()
      }
    } else {
      finish()
      completion?()
    }
  }

  func finish() {
    guard !finished else { return }
    finished = true
    if lastHeight > 0 {
      emitHeight(0, duration: 220, interactive: false, fullHeight: trayHeight)
    }
    done()
  }

  // MARK: - PHPickerViewControllerDelegate

  /** Continuous: the whole selection, each time it changes. Otherwise: the batch, once, when Add or Cancel closes the picker. */
  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    var now = Set<String>()
    for result in results {
      let id = result.assetIdentifier ?? UUID().uuidString
      now.insert(id)
      if known.contains(id) { continue }
      send("onPick", ["id": id, "name": result.itemProvider.suggestedName ?? "Photo"])
      load(result.itemProvider, id: id)
    }
    if continuous {
      for id in known.subtracting(now) { send("onRemove", ["id": id]) }
      known = now
    } else {
      dismiss()
    }
  }

  // MARK: - UISheetPresentationControllerDelegate

  /** A swipe down closed the sheet. */
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    finish()
  }

  // MARK: - Loading

  /** Reads the picked photo's file (from iCloud when it is only there) and makes an uploadable copy of it. */
  private func load(_ provider: NSItemProvider, id: String) {
    let send = self.send
    // A Live Photo also offers its bundle (still and video); take the still. HEIC, RAW and the rest become JPEG below.
    let type = provider.registeredTypeIdentifiers
      .compactMap { UTType($0) }
      .first { $0.conforms(to: .image) && !$0.identifier.contains("live-photo") } ?? .image
    let name = provider.suggestedName ?? "Photo"
    _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
      // The file is deleted when this returns, so its copy is made here.
      guard let url else {
        return send("onLoad", ["id": id, "error": error?.localizedDescription ?? "Could not read the photo."])
      }
      do {
        let photo = try Uploadable.make(from: url, type: UTType(filenameExtension: url.pathExtension) ?? type)
        send("onLoad", [
          "id": id,
          "uri": photo.url.absoluteString,
          "mime": photo.mime,
          "name": "\(name).\(photo.url.pathExtension)",
          "width": photo.width,
          "height": photo.height,
        ])
      } catch {
        send("onLoad", ["id": id, "error": error.localizedDescription])
      }
    }
  }
}

/**
 * A picked photo as the server takes it (PNG, JPEG, WebP or GIF, at most 8 MB). PNG, WebP and GIF go as they are (screenshots, an
 * animation). Everything else (HEIC, a Live Photo's still, RAW, JPEG) is redrawn upright as JPEG, at most 4096 px on its long side,
 * without its metadata, so no location leaves with it.
 */
struct Uploadable {
  let url: URL
  let mime: String
  let width: Int
  let height: Int

  private static let maxBytes = 8 * 1024 * 1024
  private static let maxSide = 4096
  private static let kept: [(UTType, String)] = [(.png, "image/png"), (.webP, "image/webp"), (.gif, "image/gif")]

  struct Failure: LocalizedError {
    let errorDescription: String?
  }

  static func make(from source: URL, type: UTType) throws -> Uploadable {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("dorks-photos", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let bytes = (try? source.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? Int.max
    if let mime = kept.first(where: { type.conforms(to: $0.0) })?.1, bytes <= maxBytes {
      let copy = dir.appendingPathComponent(UUID().uuidString).appendingPathExtension(type.preferredFilenameExtension ?? "img")
      try FileManager.default.copyItem(at: source, to: copy)
      let size = pixelSize(of: copy)
      return Uploadable(url: copy, mime: mime, width: size.0, height: size.1)
    }
    guard let image = CGImageSourceCreateWithURL(source as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) else {
      throw Failure(errorDescription: "This photo could not be read.")
    }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxSide,
    ]
    guard let drawn = CGImageSourceCreateThumbnailAtIndex(image, 0, options as CFDictionary) else {
      throw Failure(errorDescription: "This photo could not be read.")
    }
    let jpeg = dir.appendingPathComponent(UUID().uuidString).appendingPathExtension("jpg")
    guard let out = CGImageDestinationCreateWithURL(jpeg as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
      throw Failure(errorDescription: "This photo could not be converted.")
    }
    CGImageDestinationAddImage(out, drawn, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
    guard CGImageDestinationFinalize(out) else {
      throw Failure(errorDescription: "This photo could not be converted.")
    }
    return Uploadable(url: jpeg, mime: "image/jpeg", width: drawn.width, height: drawn.height)
  }

  /** A camera shot, drawn upright (its orientation applied) and at most `maxSide` on its long side, as JPEG. */
  static func jpeg(from image: UIImage) throws -> Uploadable {
    let scale = min(1, CGFloat(maxSide) / max(image.size.width, image.size.height))
    let size = CGSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let upright = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
    guard let data = upright.jpegData(compressionQuality: 0.85) else {
      throw Failure(errorDescription: "This photo could not be converted.")
    }
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("dorks-photos", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let url = dir.appendingPathComponent(UUID().uuidString).appendingPathExtension("jpg")
    try data.write(to: url)
    return Uploadable(url: url, mime: "image/jpeg", width: Int(size.width), height: Int(size.height))
  }

  private static func pixelSize(of url: URL) -> (Int, Int) {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] else { return (0, 0) }
    return ((props[kCGImagePropertyPixelWidth] as? Int) ?? 0, (props[kCGImagePropertyPixelHeight] as? Int) ?? 0)
  }
}
