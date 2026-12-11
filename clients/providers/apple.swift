// Build once with swiftc -parse-as-library. Each invocation starts a fresh
// on-device session without tools or shared conversation history.
import Foundation
import FoundationModels

@main
struct LocalModel {
    static func main() async throws {
        guard #available(macOS 26, *),
              SystemLanguageModel.default.availability == .available,
              CommandLine.arguments.count == 2,
              let limit = Int(CommandLine.arguments[1]), (1...2048).contains(limit),
              let prompt = String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8),
              (1...16384).contains(prompt.utf8.count) else { exit(2) }
        do {
            let session = LanguageModelSession(model: SystemLanguageModel.default)
            let options = GenerationOptions(samplingMode: .greedy, maximumResponseTokens: limit)
            let response = try await session.respond(to: prompt, options: options)
            FileHandle.standardOutput.write(Data(response.content.utf8))
        } catch {
            exit(3)
        }
    }
}
