import AVFoundation
import ExpoModulesCore

/**
 * Streams 16kHz mono Int16 PCM microphone chunks over `onPcm` for Gemini Transcribe Live 1 dictation.
 */
public final class AudioCaptureModule: Module {
  private var engine: AVAudioEngine?
  private var converter: AVAudioConverter?
  private let targetFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!

  public func definition() -> ModuleDefinition {
    Name("DorksAudioCapture")
    Events("onPcm")

    AsyncFunction("start") { (promise: Promise) in
      let audioSession = AVAudioSession.sharedInstance()
      let begin = { [weak self] in
        guard let self else { return }
        do {
          try self.startEngine()
          promise.resolve()
        } catch {
          self.stopEngine()
          promise.reject("ERR_AUDIO_START", error.localizedDescription)
        }
      }
      switch audioSession.recordPermission {
      case .granted:
        begin()
      case .undetermined:
        audioSession.requestRecordPermission { granted in
          DispatchQueue.main.async {
            if granted {
              begin()
            } else {
              promise.reject("ERR_MIC_DENIED", "Allow Dorks to use the microphone in Settings for voice dictation.")
            }
          }
        }
      default:
        promise.reject("ERR_MIC_DENIED", "Allow Dorks to use the microphone in Settings for voice dictation.")
      }
    }
    .runOnQueue(.main)

    Function("stop") {
      DispatchQueue.main.async {
        self.stopEngine()
      }
    }
  }

  private func startEngine() throws {
    stopEngine()
    let audioSession = AVAudioSession.sharedInstance()
    try audioSession.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .allowBluetoothHFP])
    try audioSession.setActive(true, options: .notifyOthersOnDeactivation)

    let engine = AVAudioEngine()
    let input = engine.inputNode
    let inputFormat = input.outputFormat(forBus: 0)
    guard inputFormat.sampleRate > 0, let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
      throw NSError(domain: "DorksAudioCapture", code: 1, userInfo: [NSLocalizedDescriptionKey: "Microphone input format unavailable."])
    }
    self.engine = engine
    self.converter = converter

    let outFormat = targetFormat
    input.installTap(onBus: 0, bufferSize: 2048, format: inputFormat) { [weak self] buffer, _ in
      guard let self else { return }
      let ratio = outFormat.sampleRate / inputFormat.sampleRate
      let capacity = AVAudioFrameCount(max(256, ceil(Double(buffer.frameLength) * ratio)))
      guard let converted = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: capacity) else { return }
      var consumed = false
      var error: NSError?
      let status = converter.convert(to: converted, error: &error) { _, outStatus in
        if consumed {
          outStatus.pointee = .noDataNow
          return nil
        }
        consumed = true
        outStatus.pointee = .haveData
        return buffer
      }
      guard status != .error, error == nil, converted.frameLength > 0, let ch = converted.int16ChannelData else { return }
      let byteCount = Int(converted.frameLength) * MemoryLayout<Int16>.size
      let data = Data(bytes: ch[0], count: byteCount)
      self.sendEvent("onPcm", ["data": data.base64EncodedString()])
    }

    engine.prepare()
    try engine.start()
  }

  private func stopEngine() {
    if let engine {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
    }
    engine = nil
    converter = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
