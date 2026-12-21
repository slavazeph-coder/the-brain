import Foundation

// Build separately from the app. Camera and depth quality still need field testing.
@main
struct Smoke {
    static func sample(_ x: Double, _ cameraX: Double, _ time: Double,
                       z: Double = 1, residual: Double? = nil) -> SpanSample {
        SpanSample(point: SIMD3(x, 0, 0), camera: SIMD3(cameraX, 0, z),
                   time: time, depthResidualM: residual)
    }

    static func reject(_ expected: ScanIssue, _ operation: () throws -> Void) throws {
        do {
            try operation()
            fatalError("Unexpected acceptance for \(expected)")
        } catch let issue as ScanIssue {
            precondition(issue == expected, "Expected \(expected), got \(issue)")
        }
    }

    static func testHold() throws {
        let surface = UUID()
        var hold = AimHold()
        precondition(!hold.canMark(sample(0, 0, 0), plane: surface))
        // Six rapid observations alone cannot fill a 250 ms ring.
        for i in 0...5 { hold.observe(sample(0, 0, Double(i) / 50), plane: surface) }
        precondition(hold.progress < 1)
        // Repeated callbacks for a single frame cannot fill the sample count.
        hold = AimHold()
        for t in [0.0, 0.09, 0.18, 0.27, 0.27, 0.27] {
            hold.observe(sample(0, 0, t), plane: surface)
        }
        precondition(hold.progress < 1)
        hold.observe(sample(0.002, 0, 0.30), plane: surface)
        precondition(hold.progress < 1)
        hold.observe(sample(0.004, 0, 0.36), plane: surface)
        precondition(hold.progress == 1)
        precondition(hold.canMark(sample(0.004, 0, 0.36), plane: surface))
        precondition(hold.canMark(sample(0.010, 0.020, 0.38), plane: surface))
        precondition(!hold.canMark(sample(0.004, 0, 0.35), plane: surface))
        precondition(!hold.canMark(sample(0.004, 0, 0.47), plane: surface))
        precondition(!hold.canMark(sample(0.004, 0, 0.38), plane: UUID()))
        precondition(!hold.canMark(sample(0.004, 0.021, 0.38), plane: surface))
        precondition(!hold.canMark(sample(0.011, 0, 0.38), plane: surface))
        // Small incremental drift must be checked against the original hit.
        hold.observe(sample(0.011, 0, 0.38), plane: surface)
        precondition(hold.progress == 0)
        hold.observe(sample(0.011, 0, 0.41), plane: surface)
        precondition(hold.progress > 0)
        hold.observe(sample(0.011, 0, 0.55), plane: surface)
        precondition(hold.progress == 0)
        hold.observe(sample(0.011, 0, 0.60), plane: surface)
        hold.observe(sample(0.011, 0, 0.65), plane: UUID())
        precondition(hold.progress == 0)
    }

    static func main() throws {
        try testHold()
        var plane = PhoneSpan(lidar: false)
        try reject(.incomplete) { _ = try plane.export() }
        try reject(.range) { try plane.append(sample(.nan, 0, 1)) }
        try reject(.range) { try plane.append(sample(0, 0, 1, z: 0.1)) }
        try reject(.depth) { try plane.append(sample(0, 0, 1, residual: 0.001)) }
        try plane.append(sample(0, 0, 1))
        try reject(.frame) { try plane.append(sample(1, 0, 1)) }
        try reject(.span) { try plane.append(sample(0.05, 0, 2)) }
        try plane.append(sample(1, 0, 2))
        try reject(.expired) { try plane.append(sample(0, 0.4, 91.1)) }
        try reject(.baseline) { try plane.checkAim(sample(0, 0.1, 3)) }
        try reject(.baseline) { try plane.checkAim(sample(0, 0, 3, z: 1.5)) }
        try plane.checkAim(sample(0, 0.4, 3))
        precondition(plane.samples.count == 2)
        try reject(.baseline) { try plane.append(sample(0, 0.1, 3)) }
        try reject(.baseline) { try plane.append(sample(0, 0, 3, z: 1.5)) }
        try reject(.endpoint) { try plane.append(sample(0.05, 0.4, 3)) }
        try plane.append(sample(0, 0.4, 3))
        try reject(.baseline) { try plane.append(sample(1, 0, 4)) }
        try reject(.disagreement) { try plane.append(sample(1.02, 0.4, 4)) }
        precondition(plane.result == nil)
        try plane.append(sample(1.008, 0.4, 4))
        guard let result = plane.result else { fatalError("missing estimate") }
        precondition(abs(result.meanM - 1.004) < 1e-9 && abs(result.spreadM - 0.008) < 1e-9)

        let json = try plane.export()
        guard let root = try JSONSerialization.jsonObject(with: json) as? [String: Any],
              let passes = root["passes"] as? [[String: [String: Any]]],
              passes.count == 2, let first = passes.first?["a"] else { fatalError("broken schema") }
        precondition(root["schema"] as? String == "brainsnn.phone-span.v1")
        precondition(root["source"] as? String == "arkit-plane")
        precondition(root["metricVerified"] as? Bool == false)
        precondition(first["depthResidualM"] is NSNull)
        precondition(first["tracking"] as? String == "normal")
        precondition(first["camera"] as? [Double] == [0, 0, 1])

        var lidar = PhoneSpan(lidar: true)
        try reject(.depth) { try lidar.checkAim(sample(0, 0, 1)) }
        try reject(.depth) { try lidar.checkAim(sample(0, 0, 1, residual: 0.05)) }
        try reject(.depth) { try lidar.append(sample(0, 0, 1)) }
        try reject(.depth) { try lidar.append(sample(0, 0, 1, residual: 0.031)) }
        try lidar.append(sample(0, 0, 1, residual: 0.01))
        try lidar.append(sample(1, 0, 2, residual: 0.02))
        try lidar.append(sample(0, 0.4, 3, residual: 0.02))
        try lidar.append(sample(1, 0.4, 4, residual: 0.03))
        precondition(lidar.result?.meanM == 1)
        let depthJSON = try lidar.export()
        precondition(String(decoding: depthJSON, as: UTF8.self).contains("arkit-lidar"))

        // Optional fixture paths for a cross-language import check.
        if CommandLine.arguments.count == 3 {
            try json.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
            try depthJSON.write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
        }
        print("Phone span smoke checks passed")
    }
}
