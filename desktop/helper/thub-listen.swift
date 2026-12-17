// thub-listen: 「押している間だけ」マイクで聞いて、Mac の中だけで、文字にする小さな部品。
// Terminal Hub のデスクトップアプリが、ショートカット(Control+Option+V)を押したときに、起動する。
//
// 守っていること:
//  - 文字にするのは、Mac の中(端末内の音声認識)だけ。端末内で認識できないときは、動かない(外へ送らない)。
//  - 録音は、ファイルに保存しない。音声は、メモリの中で、認識に渡すだけ。
//  - 押している間(最長20秒)だけ聞く。常に聞き続けることは、しない。
//
// 標準出力(1行に1件):  R:            聞き始めた
//                       L:<文字>      途中の認識(画面には、出さない)
//                       F:<文字>      最終の認識(空のこともある)
//                       E:<コード>    失敗(mic_denied / speech_denied / no_recognizer / no_on_device / audio_start_failed ...)
// 標準入力: 「stop」の行、または、閉じること = 聞き終わり。
//
// 使い方:  thub-listen            ふだん
//          thub-listen --check    許可の状態を表示するだけ(確認の画面は、出さない)
//          thub-listen --fake 文   試験用。マイクを使わず、与えた文を、最終の認識として返す
import Foundation
import Speech
import AVFoundation

setvbuf(stdout, nil, _IOLBF, 0)
func out(_ s: String) { print(s.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\r", with: " ")) }
let args = CommandLine.arguments
let MAX_SECONDS = 20.0

if args.contains("--check") {
    let mic = AVCaptureDevice.authorizationStatus(for: .audio).rawValue      // 0=未確認 1=制限 2=拒否 3=許可
    let sp = SFSpeechRecognizer.authorizationStatus().rawValue               // 0=未確認 1=拒否 2=制限 3=許可
    let r = SFSpeechRecognizer(locale: Locale(identifier: "ja_JP"))
    out("mic=\(mic) speech=\(sp) recognizer=\(r != nil) available=\(r?.isAvailable ?? false) onDevice=\(r?.supportsOnDeviceRecognition ?? false)")
    exit(0)
}

var stopRequested = false
var onStop: (() -> Void)? = nil
func startStdinWatcher() {
    Thread.detachNewThread {
        while let line = readLine() { if line.trimmingCharacters(in: .whitespaces) == "stop" { break } }
        DispatchQueue.main.async { stopRequested = true; onStop?() }     // 「stop」でも、入力が閉じられても、聞き終わり
    }
}

if let i = args.firstIndex(of: "--fake"), i + 1 < args.count {
    let text = args[i + 1]
    out("R:")
    onStop = { out("F:" + text); exit(0) }
    startStdinWatcher()
    RunLoop.main.run()
}

func askMic() -> Bool {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: return true
    case .notDetermined:
        let sem = DispatchSemaphore(value: 0); var ok = false
        AVCaptureDevice.requestAccess(for: .audio) { ok = $0; sem.signal() }
        sem.wait(); return ok
    default: return false
    }
}
func askSpeech() -> Bool {
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized: return true
    case .notDetermined:
        let sem = DispatchSemaphore(value: 0); var ok = false
        SFSpeechRecognizer.requestAuthorization { ok = ($0 == .authorized); sem.signal() }
        sem.wait(); return ok
    default: return false
    }
}

startStdinWatcher()
guard askMic() else { out("E:mic_denied"); exit(1) }
guard askSpeech() else { out("E:speech_denied"); exit(1) }
guard let rec = SFSpeechRecognizer(locale: Locale(identifier: "ja_JP")), rec.isAvailable else { out("E:no_recognizer"); exit(1) }
guard rec.supportsOnDeviceRecognition else { out("E:no_on_device"); exit(1) }     // 端末内で認識できないなら、外へは送らず、止まる

let req = SFSpeechAudioBufferRecognitionRequest()
req.requiresOnDeviceRecognition = true
req.shouldReportPartialResults = true
req.contextualStrings = ["日報", "週報", "作業中", "予定", "バッテリー", "未送信", "未保存", "サーバー", "タブ", "ハブ", "はい", "やめて"]

let engine = AVAudioEngine()
let input = engine.inputNode
let fmt = input.outputFormat(forBus: 0)
guard fmt.sampleRate > 0 else { out("E:no_input_device"); exit(1) }
input.installTap(onBus: 0, bufferSize: 1024, format: fmt) { buf, _ in req.append(buf) }

var latest = ""
var finished = false
func finish(_ error: Bool) {
    if finished { return }
    finished = true
    if latest.isEmpty && error { out("E:recognition_failed") } else { out("F:" + latest) }
    exit(0)
}
var stopping = false
func stopListening() {
    if stopping { return }
    stopping = true
    if engine.isRunning { engine.stop() }
    input.removeTap(onBus: 0)
    req.endAudio()
    DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) { finish(false) }      // 最終の認識が来なくても、4秒で、終える
}
onStop = { stopListening() }

let task = rec.recognitionTask(with: req) { result, error in
    DispatchQueue.main.async {
        if let r = result {
            latest = r.bestTranscription.formattedString
            if r.isFinal { finish(false) } else { out("L:" + latest) }
        } else if error != nil { finish(true) }
    }
}
_ = task

engine.prepare()
do { try engine.start() } catch { out("E:audio_start_failed"); exit(1) }
out("R:")
if stopRequested { stopListening() }      // 許可の確認を待っている間に、離された
DispatchQueue.main.asyncAfter(deadline: .now() + MAX_SECONDS) { stopListening() }    // 最長20秒
RunLoop.main.run()
