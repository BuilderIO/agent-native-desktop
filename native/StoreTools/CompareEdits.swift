// Compare edits: a small before/after wipe for two exported renders.
// Read-only: files are only opened for reading. No permissions, no MCP, no
// clipboard monitoring (the pasteboard is read once, on an explicit Paste click).
import AppKit
import ImageIO
import UniformTypeIdentifiers

// MARK: - Pure logic (covered by native/StoreToolsTests)

enum CompareImages {
    /// Longest side kept in memory. 2048px x 2 images is about 32 MB of pixels.
    static let maxPixel = 2048
    /// Refuse absurd inputs before decoding.
    static let maxFileBytes: Int64 = 512 * 1024 * 1024

    /// A `.comp` project is a package; its saved Space-bar preview is QuickLook/Preview.jpg.
    /// Any other file is used as the image itself.
    static func resolve(_ url: URL) -> URL? {
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) else { return nil }
        guard url.pathExtension.lowercased() == "comp" else { return isDir.boolValue ? nil : url }
        let preview = url.appendingPathComponent("QuickLook/Preview.jpg")
        guard preview.resolvingSymlinksInPath().path.hasPrefix(url.resolvingSymlinksInPath().path + "/"),
              FileManager.default.fileExists(atPath: preview.path) else { return nil }
        return preview
    }

    static func load(url: URL) -> CGImage? {
        guard let file = resolve(url),
              let size = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize,
              Int64(size) <= maxFileBytes,
              let src = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
        else { return nil }
        return thumbnail(src)
    }

    static func load(data: Data) -> CGImage? {
        guard Int64(data.count) <= maxFileBytes,
              let src = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        else { return nil }
        return thumbnail(src)
    }

    private static func thumbnail(_ src: CGImageSource) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(src, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
        ] as CFDictionary)
    }
}

enum WipeGeometry {
    /// Largest rect of `size`'s aspect that fits in `bounds`, centered.
    static func fit(_ size: CGSize, in bounds: CGRect) -> CGRect {
        guard size.width > 0, size.height > 0, bounds.width > 0, bounds.height > 0 else { return .zero }
        let s = min(bounds.width / size.width, bounds.height / size.height)
        let w = size.width * s, h = size.height * s
        return CGRect(x: bounds.midX - w / 2, y: bounds.midY - h / 2, width: w, height: h)
    }

    /// Both renders are fit into the same canvas rect (the larger of the two aspect
    /// fits), so the same document point lands on the same screen point in both.
    static func canvas(before: CGSize, after: CGSize, in bounds: CGRect) -> CGRect {
        let a = fit(before, in: bounds), b = fit(after, in: bounds)
        return a.width * a.height >= b.width * b.height ? a : b
    }

    static func clamp(_ f: CGFloat) -> CGFloat { min(1, max(0, f)) }

    static func dividerX(fraction: CGFloat, canvas: CGRect) -> CGFloat {
        canvas.minX + canvas.width * clamp(fraction)
    }

    static func fraction(forX x: CGFloat, canvas: CGRect) -> CGFloat {
        canvas.width > 0 ? clamp((x - canvas.minX) / canvas.width) : 0.5
    }
}

// MARK: - Views

@MainActor
private final class WipeView: NSView {
    var before: CGImage? { didSet { needsDisplay = true } }
    var after: CGImage? { didSet { needsDisplay = true } }
    private(set) var fraction: CGFloat = 0.5 { didSet { needsDisplay = true } }

    override var acceptsFirstResponder: Bool { true }
    override var isFlipped: Bool { false }

    private var canvas: CGRect {
        let inset = bounds.insetBy(dx: 12, dy: 12)
        let b = before.map { CGSize(width: $0.width, height: $0.height) } ?? .zero
        let a = after.map { CGSize(width: $0.width, height: $0.height) } ?? .zero
        return WipeGeometry.canvas(before: b, after: a, in: inset)
    }

    func setFraction(_ f: CGFloat) { fraction = WipeGeometry.clamp(f) }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.underPageBackgroundColor.setFill()
        bounds.fill()
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        let rect = canvas
        guard rect != .zero else {
            drawCentered("Drop two renders to compare")
            return
        }
        ctx.interpolationQuality = .high
        let x = WipeGeometry.dividerX(fraction: before == nil ? 0 : after == nil ? 1 : fraction, canvas: rect)

        func draw(_ image: CGImage?, clip: CGRect) {
            guard let image else { return }
            ctx.saveGState()
            ctx.clip(to: clip)
            let target = WipeGeometry.fit(CGSize(width: image.width, height: image.height), in: rect)
            ctx.draw(image, in: target)
            ctx.restoreGState()
        }
        // Checkerboard-free neutral backing so transparent renders stay readable.
        NSColor.textBackgroundColor.setFill()
        rect.fill()
        draw(before, clip: CGRect(x: rect.minX, y: rect.minY, width: x - rect.minX, height: rect.height))
        draw(after, clip: CGRect(x: x, y: rect.minY, width: rect.maxX - x, height: rect.height))

        if before != nil, after != nil {
            NSColor.white.setFill()
            NSBezierPath(rect: CGRect(x: x - 1, y: rect.minY, width: 2, height: rect.height)).fill()
            let knob = CGRect(x: x - 11, y: rect.midY - 11, width: 22, height: 22)
            ctx.saveGState()
            ctx.setShadow(offset: CGSize(width: 0, height: -1), blur: 4, color: NSColor.black.withAlphaComponent(0.35).cgColor)
            NSColor.white.setFill()
            NSBezierPath(ovalIn: knob).fill()
            ctx.restoreGState()
            NSColor.black.withAlphaComponent(0.55).setStroke()
            let arrows = NSBezierPath()
            arrows.lineWidth = 1.5
            arrows.move(to: CGPoint(x: x - 3, y: rect.midY + 4)); arrows.line(to: CGPoint(x: x - 6, y: rect.midY)); arrows.line(to: CGPoint(x: x - 3, y: rect.midY - 4))
            arrows.move(to: CGPoint(x: x + 3, y: rect.midY + 4)); arrows.line(to: CGPoint(x: x + 6, y: rect.midY)); arrows.line(to: CGPoint(x: x + 3, y: rect.midY - 4))
            arrows.stroke()
            tag("Before", at: CGPoint(x: rect.minX + 8, y: rect.maxY - 26))
            tag("After", at: CGPoint(x: rect.maxX - 8, y: rect.maxY - 26), trailing: true)
        }
    }

    private func drawCentered(_ text: String) {
        let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 13), .foregroundColor: NSColor.secondaryLabelColor]
        let s = NSAttributedString(string: text, attributes: attrs)
        let sz = s.size()
        s.draw(at: CGPoint(x: bounds.midX - sz.width / 2, y: bounds.midY - sz.height / 2))
    }

    private func tag(_ text: String, at p: CGPoint, trailing: Bool = false) {
        let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 11, weight: .medium), .foregroundColor: NSColor.white]
        let s = NSAttributedString(string: text, attributes: attrs)
        let sz = s.size()
        let r = CGRect(x: trailing ? p.x - sz.width - 12 : p.x, y: p.y, width: sz.width + 12, height: 18)
        NSColor.black.withAlphaComponent(0.55).setFill()
        NSBezierPath(roundedRect: r, xRadius: 9, yRadius: 9).fill()
        s.draw(at: CGPoint(x: r.minX + 6, y: r.minY + (18 - sz.height) / 2))
    }

    private func move(to event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        setFraction(WipeGeometry.fraction(forX: p.x, canvas: canvas))
    }
    override func mouseDown(with event: NSEvent) { window?.makeFirstResponder(self); move(to: event) }
    override func mouseDragged(with event: NSEvent) { move(to: event) }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .resizeLeftRight) }
    override func keyDown(with event: NSEvent) {
        switch event.keyCode {
        case 123: setFraction(fraction - 0.02)
        case 124: setFraction(fraction + 0.02)
        default: super.keyDown(with: event)
        }
    }
}

@MainActor
private final class SlotView: NSView {
    let title: String
    var onFile: ((URL) -> Void)?
    var onPaste: (() -> Void)?
    private let name = NSTextField(labelWithString: "Drop a render or .comp")
    var label: String { name.stringValue }
    private let thumb = NSImageView()

    init(title: String) {
        self.title = title
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 8
        layer?.borderWidth = 1
        layer?.borderColor = NSColor.separatorColor.cgColor
        registerForDraggedTypes([.fileURL])

        let heading = NSTextField(labelWithString: title)
        heading.font = .systemFont(ofSize: 12, weight: .semibold)
        name.font = .systemFont(ofSize: 11)
        name.textColor = .secondaryLabelColor
        name.lineBreakMode = .byTruncatingMiddle
        thumb.imageScaling = .scaleProportionallyUpOrDown
        thumb.wantsLayer = true
        thumb.layer?.cornerRadius = 4
        thumb.widthAnchor.constraint(equalToConstant: 44).isActive = true
        thumb.heightAnchor.constraint(equalToConstant: 44).isActive = true

        let choose = NSButton(title: "Choose…", target: self, action: #selector(choose))
        let paste = NSButton(title: "Paste", target: self, action: #selector(paste))
        [choose, paste].forEach { $0.controlSize = .small; $0.bezelStyle = .rounded }
        let texts = NSStackView(views: [heading, name, NSStackView(views: [choose, paste])])
        (texts.views.last as? NSStackView)?.spacing = 6
        texts.orientation = .vertical; texts.alignment = .leading; texts.spacing = 3
        let row = NSStackView(views: [thumb, texts])
        row.spacing = 10; row.alignment = .centerY
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
            row.topAnchor.constraint(equalTo: topAnchor, constant: 8),
            row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }

    func show(_ image: CGImage?, label: String) {
        thumb.image = image.map { NSImage(cgImage: $0, size: .zero) }
        name.stringValue = label
    }
    func setHighlight(_ on: Bool) {
        layer?.borderColor = (on ? NSColor.controlAccentColor : NSColor.separatorColor).cgColor
        layer?.borderWidth = on ? 2 : 1
    }

    @objc private func choose() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image, UTType(filenameExtension: "comp") ?? .package]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.treatsFilePackagesAsDirectories = false
        panel.message = "Choose an exported render or a .comp project"
        if panel.runModal() == .OK, let url = panel.url { onFile?(url) }
    }
    @objc private func paste() { onPaste?() }

    private func fileURL(_ info: NSDraggingInfo) -> URL? {
        (info.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL])?.first
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard fileURL(sender) != nil else { return [] }
        setHighlight(true); return .copy
    }
    override func draggingExited(_ sender: NSDraggingInfo?) { setHighlight(false) }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        setHighlight(false)
        guard let url = fileURL(sender) else { return false }
        onFile?(url); return true
    }
}

// MARK: - Entry point

@MainActor
final class CompareEdits: NSObject, NSWindowDelegate {
    private var window: NSWindow?
    private let wipe = WipeView()
    private let slotA = SlotView(title: "Before")
    private let slotB = SlotView(title: "After")
    private let status = NSTextField(labelWithString: "")

    private lazy var swap = NSButton(title: "Swap", target: self, action: #selector(swapSides))
    private lazy var clear = NSButton(title: "Clear", target: self, action: #selector(clearAll))
    func show() { show(activate: true) }

    func show(activate: Bool) {
        if window == nil { build() }
        window?.makeKeyAndOrderFront(nil)
        if activate { NSApp.activate(ignoringOtherApps: true) }
    }

    /// Test and automation hook: load both sides without UI interaction.
    func load(before: URL, after: URL) {
        set(.before, url: before)
        set(.after, url: after)
    }

    var windowID: Int { window?.windowNumber ?? 0 }
    func setDivider(_ fraction: CGFloat) { wipe.setFraction(fraction) }

    private enum Side { case before, after }

    private func build() {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 880, height: 640),
                         styleMask: [.titled, .closable, .miniaturizable, .resizable],
                         backing: .buffered, defer: false)
        w.title = "Compare edits"
        w.isReleasedWhenClosed = false
        w.minSize = NSSize(width: 560, height: 420)
        w.delegate = self
        w.center()

        slotA.onFile = { [weak self] in self?.set(.before, url: $0) }
        slotB.onFile = { [weak self] in self?.set(.after, url: $0) }
        slotA.onPaste = { [weak self] in self?.paste(.before) }
        slotB.onPaste = { [weak self] in self?.paste(.after) }

        swap.controlSize = .small
        clear.controlSize = .small
        status.font = .systemFont(ofSize: 11); status.textColor = .secondaryLabelColor
        let footer = NSStackView(views: [status, NSView(), swap, clear])
        footer.spacing = 8

        let slots = NSStackView(views: [slotA, slotB])
        slots.distribution = .fillEqually; slots.spacing = 10
        let root = NSStackView(views: [slots, wipe, footer])
        root.orientation = .vertical; root.spacing = 10
        root.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 10, right: 12)
        root.translatesAutoresizingMaskIntoConstraints = false
        wipe.translatesAutoresizingMaskIntoConstraints = false
        wipe.wantsLayer = true; wipe.layer?.cornerRadius = 8
        wipe.setContentHuggingPriority(.defaultLow, for: .vertical)
        w.contentView = NSView()
        w.contentView?.addSubview(root)
        NSLayoutConstraint.activate([
            root.leadingAnchor.constraint(equalTo: w.contentView!.leadingAnchor),
            root.trailingAnchor.constraint(equalTo: w.contentView!.trailingAnchor),
            root.topAnchor.constraint(equalTo: w.contentView!.topAnchor),
            root.bottomAnchor.constraint(equalTo: w.contentView!.bottomAnchor),
            wipe.heightAnchor.constraint(greaterThanOrEqualToConstant: 240),
        ])
        window = w
        refreshStatus()
    }

    private func set(_ side: Side, url: URL) {
        guard let image = CompareImages.load(url: url) else {
            status.stringValue = CompareImages.resolve(url) == nil && url.pathExtension.lowercased() == "comp"
                ? "That project has no saved preview. Export a render instead."
                : "Couldn't read that file as an image."
            return
        }
        apply(side, image: image, label: url.lastPathComponent)
    }

    private func apply(_ side: Side, image: CGImage?, label: String) {
        switch side {
        case .before: wipe.before = image; slotA.show(image, label: label)
        case .after: wipe.after = image; slotB.show(image, label: label)
        }
        refreshStatus()
    }

    private func paste(_ side: Side) {
        // One explicit read, only because the user clicked Paste.
        let pb = NSPasteboard.general
        if let url = (pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL])?.first {
            set(side, url: url); return
        }
        let data = pb.data(forType: .png) ?? pb.data(forType: .tiff)
        guard let data, let image = CompareImages.load(data: data) else {
            status.stringValue = "The clipboard has no image."; return
        }
        apply(side, image: image, label: "Pasted image")
    }

    @objc private func swapSides() {
        let (a, b) = (wipe.before, wipe.after)
        let (la, lb) = (slotA.label, slotB.label)
        apply(.before, image: b, label: lb)
        apply(.after, image: a, label: la)
    }
    @objc private func clearAll() {
        apply(.before, image: nil, label: "Drop a render or .comp")
        apply(.after, image: nil, label: "Drop a render or .comp")
        wipe.setFraction(0.5)
    }

    private func refreshStatus() {
        swap.isEnabled = wipe.before != nil && wipe.after != nil
        clear.isEnabled = wipe.before != nil || wipe.after != nil
        switch (wipe.before != nil, wipe.after != nil) {
        case (true, true): status.stringValue = "Drag the divider, or use the arrow keys."
        case (false, false): status.stringValue = ""
        default: status.stringValue = "Add the second render."
        }
    }

    func windowWillClose(_ notification: Notification) {
        // Release decoded pixels and the window; the caller's retained instance can show() again.
        wipe.before = nil; wipe.after = nil
        wipe.setFraction(0.5)
        slotA.show(nil, label: "Drop a render or .comp")
        slotB.show(nil, label: "Drop a render or .comp")
        slotA.onFile = nil; slotB.onFile = nil; slotA.onPaste = nil; slotB.onPaste = nil
        window?.delegate = nil
        window?.contentView = nil
        window = nil
    }
}
