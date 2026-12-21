import ARKit
import CoreVideo
import simd

// Reproject into the native camera raster so screen rotation and view cropping
// do not change the sampled pixel. Scene depth measures axial Z, not ray length.
func depthResidual(frame: ARFrame, hit: SIMD4<Float>) throws -> Double {
    guard let scene = frame.sceneDepth, let confidence = scene.confidenceMap else { throw ScanIssue.depth }
    let map = scene.depthMap
    let width = CVPixelBufferGetWidth(map)
    let height = CVPixelBufferGetHeight(map)
    guard CVPixelBufferGetPixelFormatType(map) == kCVPixelFormatType_DepthFloat32,
          CVPixelBufferGetPixelFormatType(confidence) == kCVPixelFormatType_OneComponent8,
          CVPixelBufferGetWidth(confidence) == width,
          CVPixelBufferGetHeight(confidence) == height else { throw ScanIssue.depth }

    let local = simd_inverse(frame.camera.transform) * hit
    let z = -local.z
    guard z.isFinite, z > 0 else { throw ScanIssue.depth }
    let pixel = frame.camera.intrinsics * SIMD3<Float>(local.x / z, -local.y / z, 1)
    let size = frame.camera.imageResolution
    let u = Double(pixel.x) / Double(size.width)
    let v = Double(pixel.y) / Double(size.height)
    guard (0..<1.0).contains(u), (0..<1.0).contains(v) else { throw ScanIssue.depth }
    let x = Int(u * Double(width))
    let y = Int(v * Double(height))
    guard x > 0, x < width - 1, y > 0, y < height - 1 else { throw ScanIssue.depth }

    guard CVPixelBufferLockBaseAddress(map, .readOnly) == kCVReturnSuccess else { throw ScanIssue.depth }
    defer { CVPixelBufferUnlockBaseAddress(map, .readOnly) }
    guard CVPixelBufferLockBaseAddress(confidence, .readOnly) == kCVReturnSuccess else { throw ScanIssue.depth }
    defer { CVPixelBufferUnlockBaseAddress(confidence, .readOnly) }
    guard let depths = CVPixelBufferGetBaseAddress(map),
          let levels = CVPixelBufferGetBaseAddress(confidence) else { throw ScanIssue.depth }
    let depthStride = CVPixelBufferGetBytesPerRow(map)
    let levelStride = CVPixelBufferGetBytesPerRow(confidence)
    var patch: [Double] = []
    for row in (y - 1)...(y + 1) {
        for col in (x - 1)...(x + 1) {
            let level = levels.load(fromByteOffset: row * levelStride + col, as: UInt8.self)
            let value = depths.load(fromByteOffset: row * depthStride + col * MemoryLayout<Float>.stride, as: Float.self)
            guard Int(level) == ARConfidenceLevel.high.rawValue, value.isFinite, value > 0 else {
                if row == y && col == x { throw ScanIssue.depth }
                continue
            }
            patch.append(Double(value))
        }
    }
    patch.sort()
    guard patch.count >= 5, let low = patch.first, let high = patch.last,
          high - low <= 0.05 else { throw ScanIssue.depth }
    let median = (patch[(patch.count - 1) / 2] + patch[patch.count / 2]) / 2
    return abs(median - Double(z))
}
