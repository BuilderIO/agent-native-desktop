// Straight sRGB RGBA8 in, one alpha byte per pixel out. No document paths or metadata.
import CoreGraphics
import CoreVideo
import Darwin
import Foundation
import Vision

@available(macOS 14.0, *)
func foreground(width: Int, height: Int) throws -> Data? {
    let count = width * height * 4
    var data = Data(capacity: count)
    let input = FileHandle.standardInput
    while data.count < count {
        guard let chunk = try input.read(upToCount: min(262144, count - data.count)),
              !chunk.isEmpty else { return nil }
        data.append(chunk)
    }
    guard try input.read(upToCount: 1)?.isEmpty != false,
          let provider = CGDataProvider(data: data as CFData),
          let space = CGColorSpace(name: CGColorSpace.sRGB),
          let image = CGImage(width: width, height: height, bitsPerComponent: 8,
                              bitsPerPixel: 32, bytesPerRow: width * 4, space: space,
                              bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
                              provider: provider, decode: nil, shouldInterpolate: false,
                              intent: .defaultIntent) else { return nil }
    let request = VNGenerateForegroundInstanceMaskRequest()
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    try handler.perform([request])
    guard let result = request.results?.first, !result.allInstances.isEmpty else { return nil }
    let buffer = try result.generateScaledMaskForImage(forInstances: result.allInstances, from: handler)
    guard CVPixelBufferGetWidth(buffer) == width, CVPixelBufferGetHeight(buffer) == height,
          CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return nil }
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
    let stride = CVPixelBufferGetBytesPerRow(buffer)
    let format = CVPixelBufferGetPixelFormatType(buffer)
    let componentSize: Int
    switch format {
    case kCVPixelFormatType_OneComponent32Float: componentSize = MemoryLayout<Float>.size
    case kCVPixelFormatType_OneComponent8: componentSize = 1
    default: return nil
    }
    guard stride >= width * componentSize,
          stride <= CVPixelBufferGetDataSize(buffer) / height else { return nil }
    var alpha = Data(capacity: width * height)
    for y in 0..<height {
        let row = base.advanced(by: y * stride)
        switch format {
        case kCVPixelFormatType_OneComponent32Float:
            let floats = row.assumingMemoryBound(to: Float.self)
            for x in 0..<width {
                let value = floats[x]
                alpha.append(value.isFinite ? UInt8((min(1, max(0, value)) * 255).rounded()) : 0)
            }
        case kCVPixelFormatType_OneComponent8:
            alpha.append(row.assumingMemoryBound(to: UInt8.self), count: width)
        default:
            return nil
        }
    }
    return alpha
}

let args = CommandLine.arguments
guard #available(macOS 14.0, *), args.count == 3,
      let w = Int(args[1]), let h = Int(args[2]), w > 0, h > 0,
      w <= 8192, h <= 8192, w * h <= 48 * 1024 * 1024,
      let mask = try? foreground(width: w, height: h), mask.count == w * h else { exit(1) }
signal(SIGPIPE, SIG_IGN)
do {
    try FileHandle.standardOutput.write(contentsOf: mask)
} catch {
    exit(1)
}
