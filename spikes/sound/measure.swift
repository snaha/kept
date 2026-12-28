import Foundation
import AVFoundation
import MusicUnderstanding

struct Item: Decodable {
    let path: String
}

@main
struct Measure {
    static func main() async throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1])
        let items = try JSONDecoder().decode([Item].self, from: Data(contentsOf: root.appendingPathComponent("display.json")))
        let channels: [InstrumentActivityResult.Instrument] = [.vocal, .drum, .bass, .other]
        let started = Date()
        for (index, item) in items.enumerated() {
            let out = root.appendingPathComponent("native-\(index).json")
            if FileManager.default.fileExists(atPath: out.path) { continue }
            do {
                let t = Date()
                let asset = AVURLAsset(url: URL(fileURLWithPath: item.path), options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
                let session = try await MusicUnderstandingSession(asset: asset)
                let result = try await session.analyze()
                var row: [String: Any] = ["seconds": Date().timeIntervalSince(t)]
                if let activity = result.instrumentActivity {
                    for channel in channels {
                        row[channel.rawValue] = activity.ranges[channel]?.map { [$0.start.seconds, $0.end.seconds] } ?? []
                    }
                }
                if let rhythm = result.rhythm {
                    row["bpm"] = rhythm.beatsPerMinute
                    row["beats"] = rhythm.beats.map { $0.seconds }
                }
                if let structure = result.structure { row["sections"] = structure.sections.map { [$0.start.seconds, $0.end.seconds] } }
                if let pace = result.pace { row["pace"] = pace.ranges.map { [$0.range.start.seconds, $0.range.end.seconds, $0.value] } }
                if let db = result.loudness, db.integrated.value.isFinite { row["lufs"] = db.integrated.value }
                if let key = result.key { row["keys"] = key.ranges.map { [$0.value.tonic.rawValue, $0.value.mode.rawValue] } }
                try JSONSerialization.data(withJSONObject: row).write(to: out, options: [])
            } catch {
                print(index, (error as NSError).domain, (error as NSError).code)
                if index == 0 { return }
            }
        }
        print("elapsed", Date().timeIntervalSince(started))
    }
}
