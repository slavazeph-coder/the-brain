import Foundation

// Coordinates are frozen at each tap in one uninterrupted ARKit world frame.
struct SpanSample: Encodable {
    let point: SIMD3<Double>
    let camera: SIMD3<Double>
    let time: Double
    let depthResidualM: Double?

    private enum CodingKeys: String, CodingKey { case point, camera, time, tracking, depthResidualM }

    func encode(to encoder: Encoder) throws {
        var record = encoder.container(keyedBy: CodingKeys.self)
        try record.encode([point.x, point.y, point.z], forKey: .point)
        try record.encode([camera.x, camera.y, camera.z], forKey: .camera)
        try record.encode(time, forKey: .time)
        try record.encode("normal", forKey: .tracking)
        // The importer requires an explicit null on devices without depth.
        try record.encode(depthResidualM, forKey: .depthResidualM)
    }
}

enum ScanIssue: String, Error {
    case frame = "Hold still and wait for tracking."
    case expired = "Scan expired. Start again at A."
    case range = "Stand 35 cm to 3 m from this point."
    case plane = "Slowly scan a textured wall or floor until ARKit finds the surface."
    case depth = "Depth is unclear here. Try another angle on a solid, matte surface."
    case span = "Choose a span from 20 cm to 5 m."
    case baseline = "Step sideways at least 20 cm for a different view."
    case endpoint = "The marks moved. Scan both points again in the same order."
    case disagreement = "The two lengths disagree. Rescan both points."
    case incomplete = "Finish both passes before saving."
}

private func magnitude(_ v: SIMD3<Double>) -> Double {
    sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
}

struct PhoneSpan {
    let lidar: Bool
    let sessionId = UUID()
    private(set) var samples: [SpanSample] = []

    init(lidar: Bool) { self.lidar = lidar }

    struct Result {
        let meanM: Double
        let spreadM: Double
    }

    var result: Result? {
        guard samples.count == 4 else { return nil }
        let first = magnitude(samples[0].point - samples[1].point)
        let second = magnitude(samples[2].point - samples[3].point)
        return Result(meanM: (first + second) / 2, spreadM: abs(first - second))
    }

    // ARKit tracking state and plane membership are checked at capture.
    // Never publish a partial result or discard a disagreeing pass selectively.
    mutating func append(_ next: SpanSample) throws {
        let i = samples.count
        guard i < 4, next.time.isFinite, next.time >= 0 else { throw ScanIssue.frame }
        if let last = samples.last, last.time >= next.time { throw ScanIssue.frame }
        if let first = samples.first, next.time - first.time > 90 { throw ScanIssue.expired }
        for p in [next.point, next.camera] {
            guard abs(p.x) <= 1000, abs(p.y) <= 1000, abs(p.z) <= 1000 else { throw ScanIssue.range }
        }
        let ray = next.point - next.camera
        let distance = magnitude(ray)
        guard (0.35...3.0).contains(distance) else { throw ScanIssue.range }
        if lidar {
            guard let residual = next.depthResidualM, (0...0.03).contains(residual) else { throw ScanIssue.depth }
        } else if next.depthResidualM != nil {
            throw ScanIssue.depth
        }
        if i >= 2 {
            let old = samples[i - 2]
            let prior = old.point - old.camera
            let p = prior / magnitude(prior)
            let q = ray / distance
            let cosine = p.x * q.x + p.y * q.y + p.z * q.z
            guard magnitude(next.camera - old.camera) >= 0.20,
                  cosine <= cos(Double.pi / 36) else { throw ScanIssue.baseline }
            guard magnitude(next.point - old.point) <= 0.025 + 1e-9 else { throw ScanIssue.endpoint }
        }
        if i == 1 || i == 3 {
            let span = magnitude(next.point - samples[i - 1].point)
            guard (0.20...5.0).contains(span) else { throw ScanIssue.span }
            if i == 3 {
                let first = magnitude(samples[0].point - samples[1].point)
                let tolerance = min(0.025, max(0.010, 0.01 * (first + span) / 2))
                guard abs(span - first) <= tolerance + 1e-9 else { throw ScanIssue.disagreement }
            }
        }
        samples.append(next)
    }

    func export() throws -> Data {
        struct Pass: Encodable { let a, b: SpanSample }
        struct Evidence: Encodable {
            let schema = "brainsnn.phone-span.v1"
            let source: String
            let sessionId: UUID
            let units = "m"
            let metricVerified = false
            let passes: [Pass]
        }
        guard result != nil else { throw ScanIssue.incomplete }
        let evidence = Evidence(source: lidar ? "arkit-lidar" : "arkit-plane", sessionId: sessionId,
                                passes: [Pass(a: samples[0], b: samples[1]), Pass(a: samples[2], b: samples[3])])
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try encoder.encode(evidence)
    }
}
