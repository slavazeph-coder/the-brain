import ARKit
import SwiftUI
import UniformTypeIdentifiers

@main
struct MeasureApp: App {
    var body: some Scene {
        WindowGroup { MeasureScreen().preferredColorScheme(.dark) }
    }
}

private struct CameraPreview: UIViewRepresentable {
    let view: ARSCNView

    func makeUIView(context: Context) -> ARSCNView { view }
    func updateUIView(_ uiView: ARSCNView, context: Context) {}
}

private struct SpanDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.json] }
    let data: Data

    init(_ data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        guard let bytes = configuration.file.regularFileContents else {
            throw CocoaError(.fileReadCorruptFile)
        }
        data = bytes
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

@MainActor
private struct MeasureScreen: View {
    @Environment(\.scenePhase) private var phase
    @StateObject private var model = ScanModel()
    @State private var document: SpanDocument?
    @State private var saving = false

    private var prompt: String {
        switch model.span.samples.count {
        case 0: return "Scan the surface slowly. Centre the dot on a distinct mark."
        case 1: return "Aim at the other end of the span."
        case 2: return "Step sideways about 40 cm. Aim at the same first mark."
        default: return "From this new angle, find the same second mark."
        }
    }

    private func save() {
        do {
            document = SpanDocument(try model.span.export())
            saving = true
        } catch {
            model.notice = "Couldn’t prepare this measurement."
        }
    }

    var body: some View {
        VStack(spacing: 16) {
            HStack {
                Text("BrainSNN").font(.headline)
                Spacer()
                Text(model.span.lidar ? "ARKit + LiDAR" : "ARKit planes")
                    .font(.caption).foregroundStyle(.secondary)
            }
            CameraPreview(view: model.view)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay {
                    if model.span.result == nil {
                        ZStack {
                            Circle().stroke(.white.opacity(0.6), lineWidth: 2)
                            Circle().trim(from: 0, to: CGFloat(model.holdProgress))
                                .stroke(Color.mint, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                                .rotationEffect(.degrees(-90))
                            Circle().frame(width: 5, height: 5)
                                .foregroundStyle(model.holdProgress >= 1 ? Color.mint : .white)
                        }
                        .frame(width: 38, height: 38)
                        .shadow(color: .black, radius: 2)
                        .accessibilityHidden(true)
                    }
                }
                .overlay(alignment: .bottom) {
                    if model.span.result == nil && model.tracking {
                        Text(model.aimHint)
                            .font(.subheadline.weight(.medium))
                            .multilineTextAlignment(.center)
                            .foregroundStyle(model.holdProgress >= 1 ? Color.mint : .white)
                            .padding(10).background(.black.opacity(0.75), in: RoundedRectangle(cornerRadius: 12))
                            .padding(12)
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 20))
                .accessibilityLabel("Centre the camera on a mark")
            if let result = model.span.result {
                Text("Estimated span").font(.subheadline)
                Text("\(Int((100 * result.meanM).rounded())) cm")
                    .font(.system(size: 48, weight: .bold, design: .rounded))
                Text(String(format: "Passes differ by %.1f cm", result.spreadM * 100))
                Text("Both passes can share a bias. Verify before cutting or ordering.")
                    .font(.footnote).foregroundStyle(.secondary)
            } else {
                let count = model.span.samples.count
                HStack {
                    Text(count < 2 ? "Pass 1 of 2" : "Pass 2 of 2").font(.headline)
                    Spacer()
                    Text(model.tracking ? "Tracking" : "Finding position").font(.caption)
                }
                Text(prompt).frame(maxWidth: .infinity, alignment: .leading)
            }
            if let notice = model.notice {
                Text(notice).font(.footnote).foregroundStyle(.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack {
                Button("Restart") {
                    document = nil
                    model.reset()
                }
                .buttonStyle(.bordered)
                Spacer()
                if model.span.result != nil {
                    Button("Save JSON", systemImage: "square.and.arrow.down", action: save)
                } else {
                    Button(model.span.samples.count.isMultiple(of: 2) ? "Mark A" : "Mark B",
                           systemImage: "scope", action: model.mark)
                        .disabled(!model.tracking || model.holdProgress < 1)
                        .accessibilityHint(Text(model.aimHint))
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .tint(.mint)
        }
        .padding()
        .onChange(of: phase, initial: true) { _, newPhase in
            if newPhase == .active { model.start() }
            if newPhase == .background { model.stop() }
        }
        .onDisappear { model.stop() }
        .fileExporter(isPresented: $saving, document: document, contentType: .json,
                      defaultFilename: "BrainSNN-\(model.span.sessionId.uuidString.prefix(8))") { outcome in
            switch outcome {
            case .success: model.notice = "File saved. Import it into BrainSNN."
            case .failure(let error): model.notice = error.localizedDescription
            }
        }
    }
}
