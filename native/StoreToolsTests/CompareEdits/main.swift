import AppKit
import ImageIO
import UniformTypeIdentifiers

// Compiled together with native/StoreTools/CompareEdits.swift. Touches only a temp directory it creates.
// swiftc -O native/StoreToolsTests/CompareEdits/main.swift native/StoreTools/CompareEdits.swift -o <out>

var failures = 0
func check(_ condition: Bool, _ name: String) {
    if !condition {
        failures += 1
        FileHandle.standardError.write(Data("FAIL \(name)\n".utf8))
    }
}

let fm = FileManager.default
let base = fm.temporaryDirectory.appendingPathComponent("compare-edits-\(UUID().uuidString)")
try! fm.createDirectory(at: base, withIntermediateDirectories: true)
defer { try? fm.removeItem(at: base) }

func solid(_ w: Int, _ h: Int, _ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> CGImage {
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(CGColor(red: r, green: g, blue: b, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    return ctx.makeImage()!
}
func encode(_ image: CGImage, as type: UTType) -> Data {
    let data = NSMutableData()
    let d = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(d, image, nil)
    CGImageDestinationFinalize(d)
    return data as Data
}
func write(_ image: CGImage, _ name: String, as type: UTType = .png) -> URL {
    let url = base.appendingPathComponent(name)
    try! fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try! encode(image, as: type).write(to: url)
    return url
}
func comp(_ name: String, preview: CGImage?) -> URL {
    let pkg = base.appendingPathComponent(name)
    try! fm.createDirectory(at: pkg.appendingPathComponent("QuickLook"), withIntermediateDirectories: true)
    try! Data("not a real project".utf8).write(to: pkg.appendingPathComponent("Project.json"))
    if let preview { try! encode(preview, as: .jpeg).write(to: pkg.appendingPathComponent("QuickLook/Preview.jpg")) }
    return pkg
}
/// Every file path with its size and modification time, so any write, touch or rename shows up.
func snapshot(_ root: URL) -> [String] {
    let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey, .isDirectoryKey]
    var out: [String] = []
    let e = fm.enumerator(at: root, includingPropertiesForKeys: keys)!
    for case let url as URL in e {
        let v = try! url.resourceValues(forKeys: Set(keys))
        out.append("\(url.path)|\(v.fileSize ?? -1)|\(v.contentModificationDate?.timeIntervalSince1970 ?? 0)")
    }
    return out.sorted()
}

// MARK: .comp projects

let wide = solid(300, 200, 0.9, 0.4, 0.1)
let tall = solid(100, 300, 0.1, 0.4, 0.9)
let goodComp = comp("good.comp", preview: wide)
check(CompareImages.resolve(goodComp)?.lastPathComponent == "Preview.jpg", "comp resolves to QuickLook/Preview.jpg")
let upper = comp("UPPER.COMP", preview: wide)
check(CompareImages.load(url: upper) != nil, "comp extension match is case-insensitive")
let loadedComp = CompareImages.load(url: goodComp)
check(loadedComp?.width == 300 && loadedComp?.height == 200, "comp preview decodes at its own size")
let noPreview = comp("empty.comp", preview: nil)
check(CompareImages.resolve(noPreview) == nil && CompareImages.load(url: noPreview) == nil, "comp without a saved preview is refused")
let flatComp = base.appendingPathComponent("flat.comp")
try! Data("x".utf8).write(to: flatComp)
check(CompareImages.load(url: flatComp) == nil, "a .comp that is a plain file is refused")
let badPreview = comp("bad.comp", preview: nil)
try! Data("garbage".utf8).write(to: badPreview.appendingPathComponent("QuickLook/Preview.jpg"))
check(CompareImages.load(url: badPreview) == nil, "corrupt comp preview is refused")

// MARK: plain assets

let png = write(wide, "render.png")
let jpg = write(tall, "render.jpg", as: .jpeg)
check(CompareImages.resolve(png) == png, "plain file resolves to itself")
check(CompareImages.load(url: png)?.width == 300, "png loads")
check(CompareImages.load(url: jpg)?.height == 300, "jpeg loads")
check(CompareImages.load(url: base.appendingPathComponent("missing.png")) == nil, "missing file is refused")
let folder = base.appendingPathComponent("folder")
try! fm.createDirectory(at: folder, withIntermediateDirectories: true)
check(CompareImages.load(url: folder) == nil && CompareImages.resolve(folder) == nil, "a plain folder is refused")
let text = base.appendingPathComponent("notes.txt")
try! Data("hello".utf8).write(to: text)
check(CompareImages.load(url: text) == nil, "a non-image file is refused")
let big = write(solid(CompareImages.maxPixel * 2, 600, 0.2, 0.5, 0.3), "big.png")
let bigLoaded = CompareImages.load(url: big)
check(bigLoaded?.width == CompareImages.maxPixel && bigLoaded!.height <= CompareImages.maxPixel, "oversize render is downscaled to maxPixel")
check(CompareImages.load(data: encode(wide, as: .png))?.width == 300, "pasted png data loads")
check(CompareImages.load(data: Data("nope".utf8)) == nil, "pasted garbage is refused")
check(CompareImages.load(data: Data()) == nil, "empty paste is refused")

// MARK: geometry

let box = CGRect(x: 0, y: 0, width: 800, height: 400)
let f1 = WipeGeometry.fit(CGSize(width: 300, height: 200), in: box)
check(f1.height == 400 && f1.width == 600 && f1.midX == 400 && f1.midY == 200, "fit letterboxes and centers")
let f2 = WipeGeometry.fit(CGSize(width: 100, height: 300), in: box)
check(abs(f2.height - 400) < 0.001 && abs(f2.width - 400.0 / 3) < 0.001, "fit pillarboxes a tall image")
check(WipeGeometry.fit(.zero, in: box) == .zero && WipeGeometry.fit(CGSize(width: 1, height: 1), in: .zero) == .zero, "fit guards empty sizes")
check(WipeGeometry.canvas(before: CGSize(width: 300, height: 200), after: CGSize(width: 100, height: 300), in: box) == f1, "canvas takes the larger aspect fit")
check(WipeGeometry.canvas(before: CGSize(width: 100, height: 300), after: CGSize(width: 300, height: 200), in: box) == f1, "canvas is order independent")
check(WipeGeometry.canvas(before: .zero, after: .zero, in: box) == .zero, "canvas of nothing is empty")
check(WipeGeometry.clamp(-1) == 0 && WipeGeometry.clamp(2) == 1 && WipeGeometry.clamp(0.3) == 0.3, "clamp")
check(WipeGeometry.dividerX(fraction: 0.5, canvas: f1) == 400, "divider at half is canvas center")
check(WipeGeometry.dividerX(fraction: -3, canvas: f1) == f1.minX && WipeGeometry.dividerX(fraction: 9, canvas: f1) == f1.maxX, "divider stays on the canvas")
check(abs(WipeGeometry.fraction(forX: f1.minX + f1.width * 0.25, canvas: f1) - 0.25) < 0.0001, "fraction inverts dividerX")
check(WipeGeometry.fraction(forX: -50, canvas: f1) == 0 && WipeGeometry.fraction(forX: 5000, canvas: f1) == 1, "pointer outside the canvas clamps")
check(WipeGeometry.fraction(forX: 10, canvas: .zero) == 0.5, "zero-width canvas keeps the divider centered")

// MARK: nonmutation: loading, comparing and closing never write to the inputs

let before = snapshot(base)
_ = CompareImages.load(url: goodComp); _ = CompareImages.load(url: png); _ = CompareImages.load(url: noPreview)
_ = CompareImages.load(url: big); _ = CompareImages.load(url: text); _ = CompareImages.load(url: folder)

// MARK: lifecycle (offscreen: accessory policy, never activated)

MainActor.assumeIsolated {
    _ = NSApplication.shared
    NSApp.setActivationPolicy(.accessory)
    let t = CompareEdits()
    check(t.windowID == 0, "no window before show")
    t.show(activate: false)
    let first = t.windowID
    check(first != 0 && NSApp.windows.contains { $0.title == "Compare edits" }, "show builds the window")
    t.show(activate: false)
    check(t.windowID == first, "showing twice reuses the window")
    t.load(before: goodComp, after: png)
    t.setDivider(0.25); t.setDivider(7); t.setDivider(-7)
    t.load(before: noPreview, after: text)
    t.load(before: jpg, after: goodComp)
    NSApp.windows.first { $0.title == "Compare edits" && $0.isVisible }?.close()
    check(t.windowID == 0, "close releases the window")
    check(!NSApp.windows.contains { $0.title == "Compare edits" && $0.isVisible }, "no visible window after close")
    t.show(activate: false)
    check(t.windowID != 0, "can show again after close")
    NSApp.windows.first { $0.title == "Compare edits" && $0.isVisible }?.close()
    t.show(activate: false)
    NSApp.windows.first { $0.title == "Compare edits" && $0.isVisible }?.close()
    check(t.windowID == 0, "repeated open and close settles closed")
}
check(snapshot(base) == before, "inputs are byte, size and mtime identical after load and lifecycle")

if failures > 0 {
    FileHandle.standardError.write(Data("\(failures) failure(s)\n".utf8))
    exit(1)
}
print("compare-edits tests passed")
