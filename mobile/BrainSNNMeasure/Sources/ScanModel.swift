import ARKit
import AVFoundation
import SceneKit
import SwiftUI
import UIKit
import simd

@MainActor
final class ScanModel: NSObject, ObservableObject, ARSessionDelegate {
    let view = ARSCNView(frame: .zero)
    @Published private(set) var span = PhoneSpan(lidar: ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth))
    @Published private(set) var tracking = false
    @Published var notice: String?
    private var running = false
    private var marker: SCNNode?
    private var startedAt: TimeInterval?
    private var lastFrameAt: Date?

    func start() {
        guard !running, span.result == nil else { return }
        guard ARWorldTrackingConfiguration.isSupported else {
            notice = "This feature needs an iPhone with ARKit world tracking."
            return
        }
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        guard status == .authorized || status == .notDetermined else {
            notice = "Allow camera access in Settings and try again."
            return
        }
        let config = ARWorldTrackingConfiguration()
        config.planeDetection = [.horizontal, .vertical]
        if span.lidar { config.frameSemantics.insert(.sceneDepth) }
        view.session.delegateQueue = .main
        view.session.delegate = self
        running = true
        tracking = false
        notice = nil
        startedAt = nil
        lastFrameAt = nil
        view.session.run(config, options: [.resetTracking, .removeExistingAnchors])
    }

    func stop() {
        running = false
        tracking = false
        view.session.pause()
        if span.result == nil { clearMarks() }
    }

    func reset() {
        stop()
        clearMarks()
        start()
    }

    private func clearMarks() {
        marker?.removeFromParentNode()
        marker = nil
        span = PhoneSpan(lidar: span.lidar)
    }

    private func sample() throws -> SpanSample {
        guard running, tracking, let frame = view.session.currentFrame,
              let startedAt, frame.timestamp > startedAt,
              let lastFrameAt, (0..<0.2).contains(Date().timeIntervalSince(lastFrameAt)),
              case .normal = frame.camera.trackingState else { throw ScanIssue.frame }
        let center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        guard let query = view.raycastQuery(from: center, allowing: .existingPlaneGeometry, alignment: .any),
              let hit = view.session.raycast(query).first,
              let plane = hit.anchor as? ARPlaneAnchor else { throw ScanIssue.plane }
        guard view.session.currentFrame?.timestamp == frame.timestamp else { throw ScanIssue.frame }
        let axis = plane.transform.columns.1
        let normal = SIMD3<Float>(axis.x, axis.y, axis.z)
        // Avoid extrapolating through the surface at a grazing angle.
        guard abs(simd_dot(normal, query.direction)) >= 0.2 else { throw ScanIssue.plane }

        let p = hit.worldTransform.columns.3
        let c = frame.camera.transform.columns.3
        var residual: Double?
        if span.lidar { residual = try depthResidual(frame: frame, hit: p) }
        return SpanSample(point: SIMD3(Double(p.x), Double(p.y), Double(p.z)),
                          camera: SIMD3(Double(c.x), Double(c.y), Double(c.z)),
                          time: frame.timestamp - startedAt, depthResidualM: residual)
    }

    func mark() {
        do {
            let next = try sample()
            try span.append(next)
            notice = nil
            marker?.removeFromParentNode()
            marker = nil
            if span.samples.count.isMultiple(of: 2) {
                // Hide the previous pass before re-aiming at the physical marks.
                if span.result != nil { stop() }
            } else {
                let dot = SCNSphere(radius: 0.008)
                dot.firstMaterial?.diffuse.contents = UIColor.systemMint
                dot.firstMaterial?.lightingModel = .constant
                let node = SCNNode(geometry: dot)
                node.simdPosition = SIMD3<Float>(next.point)
                view.scene.rootNode.addChildNode(node)
                marker = node
            }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        } catch let issue as ScanIssue {
            switch issue {
            case .endpoint, .disagreement, .expired:
                clearMarks()
            default:
                break
            }
            notice = issue.rawValue
        } catch {
            notice = "Unable to mark this point. Try again."
        }
    }

    // ARSession is configured to dispatch all delegate callbacks on the main queue.
    nonisolated func session(_ session: ARSession, didUpdate frame: ARFrame) {
        MainActor.assumeIsolated {
            guard running else { return }
            if startedAt == nil { startedAt = frame.timestamp }
            lastFrameAt = Date()
            if case .normal = frame.camera.trackingState {
                guard !tracking else { return }
                tracking = true
                notice = nil
            } else {
                guard tracking else { return }
                if !span.samples.isEmpty { clearMarks() }
                tracking = false
                notice = "Tracking changed. Move slowly in good light and start at A."
            }
        }
    }

    nonisolated func sessionWasInterrupted(_ session: ARSession) {
        MainActor.assumeIsolated {
            guard running else { return }
            stop()
            notice = "Scan interrupted. Start again at A."
        }
    }

    nonisolated func sessionInterruptionEnded(_ session: ARSession) {
        MainActor.assumeIsolated { start() }
    }

    nonisolated func session(_ session: ARSession, didFailWithError error: Error) {
        MainActor.assumeIsolated {
            stop()
            notice = error.localizedDescription
        }
    }
}
