import Foundation

func rejects<T>(_ task: () throws -> T) {
    do { _ = try task(); fatalError("Invalid input was accepted") }
    catch {}
}

let source = "🎙️ Avah Lee met Avah and Avahson. Avah Lee!"
let fix = try TranscriptCorrections.correct(source, rules: "Avah = Ava\nAvah Lee = Mia Li\nMia Li = OTHER")
precondition(fix.text == "🎙️ Mia Li met Ava and Avahson. Mia Li!")
precondition(fix.count == 3 && (source as NSString).substring(with: fix.first!) == "Avah Lee")
let literal = try TranscriptCorrections.correct("C++ costs $4, not C. 中文Avah", rules: "C++ = C#\r\n$4 = $5")
precondition(literal.text == "C# costs $5, not C. 中文Avah")
let untouched = try TranscriptCorrections.correct("Ava", rules: "ava = Eva")
precondition(untouched.count == 0 && untouched.first == nil && untouched.text == "Ava")
for rule in ["", "X=x\nX=y", "X=", "=Y", "X", "X=X"] {
    rejects { try TranscriptCorrections.correct(source, rules: rule) }
}
rejects { try TranscriptCorrections.correct(String(repeating: "a", count: 1_000_001), rules: "a=b") }
rejects { try TranscriptCorrections.correct(String(repeating: "a ", count: 20_001), rules: "a=b") }
let srt = "\u{feff}7\r\n00:00:00,250 --> 00:00:02,500\r\nAva & <Sam>\r\n\r\n8\r\n00:00:02,000 --> 00:00:02,600\r\nThis line should wrap into several lines because it contains several words and exceeds the configured width."
let captions = try CaptionCheck.convert(srt)
precondition(captions.count == 2 && captions.issues.count == 1)
precondition(captions.issues[0].contains("overlap") && captions.issues[0].contains("20 characters") && captions.issues[0].contains("long caption"))
precondition(captions.vtt.hasPrefix("WEBVTT\n\n1\n00:00:00.250 --> 00:00:02.500\nAva &amp; &lt;Sam&gt;\n\n2\n"))
precondition(captions.vtt.contains("00:00:02.000 --> 00:00:02.600"))
precondition(captions.vtt.split(separator: "\n").allSatisfy { $0.count <= 42 })
let clean = try CaptionCheck.convert("00:00:01,000 --> 00:00:03,000\n- Yes\n- No\n")
precondition(clean.issues.isEmpty && clean.vtt.hasSuffix("- Yes\n- No\n\n"))
for invalid in ["00:00:00,000 --> 00:00:01,000\nA\n2\n00:00:02,000 --> 00:00:03,000\nB", "", "plain text", "1\n00:00:00,000 --> 00:00:00,000\nZero",
                "00:60:00,000 --> 01:00:01,000\nNo", "00:00:00,100 --> 00:00:00,200\n",
                "00:00:00,500 --> 00:00:01,000\nA\n\n00:00:00,100 --> 00:00:00,200\nB"] {
    rejects { try CaptionCheck.convert(invalid) }
}
print("OpenWhispr transcript and caption checks passed")
