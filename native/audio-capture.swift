// audio-capture — capture audio and write raw 48 kHz mono float32 little-endian
// samples to a file.
//
// Two sources:
//   --source system (default)  what the Mac is playing, via ScreenCaptureKit
//   --source mic               the microphone (or any input device), via AVAudioEngine
//
// Usage: audio-capture [seconds] [output.f32] [--source system|mic]
//        audio-capture --devices        (prints "MIC <count>" and exits)
//   stdout: "CAPTURING <s>" then "BYTES <n>"   (--devices: "MIC <n>")
//   stderr: "ERR <reason>" on failure (exit 1)
//
// Built universal (arm64 + x86_64) with -target *-apple-macos14.0 so the same
// binary runs on macOS 14, 15, 26 and 27.

import Foundation
import AVFoundation
import ScreenCaptureKit
import CoreAudio
import CoreMedia
import AudioToolbox

struct CaptureFailure: Error, CustomStringConvertible {
    let message: String
    init(_ message: String) { self.message = message }
    var description: String { message }
}

final class AudioSink: NSObject, SCStreamOutput {
    private let handle: FileHandle
    private let lock = NSLock()
    private var written = 0
    private var logged = false
    private let debug = ProcessInfo.processInfo.environment["AUDITID_CAPTURE_DEBUG"] == "1"

    init(handle: FileHandle) {
        self.handle = handle
        super.init()
    }

    var frames: Int {
        lock.lock()
        defer { lock.unlock() }
        return written
    }

    /// Append raw float32 LE samples. Both capture paths go through here so the
    /// byte count printed on exit always matches what landed in the file.
    func append(_ data: Data) {
        guard !data.isEmpty else { return }
        lock.lock()
        handle.write(data)
        written += data.count / 4
        lock.unlock()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, CMSampleBufferIsValid(sampleBuffer) else { return }
        guard let format = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPointer = CMAudioFormatDescriptionGetStreamBasicDescription(format) else { return }
        let asbd = asbdPointer.pointee
        if debug && !logged {
            logged = true
            let line = "debug: asbd rate=\(asbd.mSampleRate) ch=\(asbd.mChannelsPerFrame) bits=\(asbd.mBitsPerChannel) flags=0x\(String(asbd.mFormatFlags, radix: 16)) bytesPerFrame=\(asbd.mBytesPerFrame)\n"
            FileHandle.standardError.write(Data(line.utf8))
        }

        var blockBuffer: CMBlockBuffer?
        var list = AudioBufferList()
        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: &list,
            bufferListSize: MemoryLayout<AudioBufferList>.size,
            blockBufferAllocator: kCFAllocatorDefault,
            blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
            blockBufferOut: &blockBuffer)
        guard status == noErr else { return }

        let buffers = UnsafeMutableAudioBufferListPointer(&list)
        let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        let bits = Int(asbd.mBitsPerChannel)
        var chunk = Data()

        for buffer in buffers {
            guard let data = buffer.mData else { continue }
            let size = Int(buffer.mDataByteSize)
            if isFloat && bits == 32 {
                chunk.append(Data(bytes: data, count: size))
            } else if bits == 16 {
                let count = size / 2
                let source = data.assumingMemoryBound(to: Int16.self)
                var floats = [Float](repeating: 0, count: count)
                for index in 0..<count { floats[index] = Float(source[index]) / 32768.0 }
                floats.withUnsafeBufferPointer { chunk.append(Data(bytes: $0.baseAddress!, count: count * 4)) }
            } else if isFloat && bits == 64 {
                let count = size / 8
                let source = data.assumingMemoryBound(to: Double.self)
                var floats = [Float](repeating: 0, count: count)
                for index in 0..<count { floats[index] = Float(source[index]) }
                floats.withUnsafeBufferPointer { chunk.append(Data(bytes: $0.baseAddress!, count: count * 4)) }
            } else if bits == 32 && !isFloat {
                let count = size / 4
                let source = data.assumingMemoryBound(to: Int32.self)
                var floats = [Float](repeating: 0, count: count)
                for index in 0..<count { floats[index] = Float(source[index]) / 2147483648.0 }
                floats.withUnsafeBufferPointer { chunk.append(Data(bytes: $0.baseAddress!, count: count * 4)) }
            }
        }

        append(chunk)
    }
}

func makeOutputStream(_ path: String) throws -> FileHandle {
    let manager = FileManager.default
    let parent = (path as NSString).deletingLastPathComponent
    if !parent.isEmpty && !manager.fileExists(atPath: parent) {
        throw CaptureFailure("cannot write \(path): no such directory")
    }
    if !manager.fileExists(atPath: path) {
        guard manager.createFile(atPath: path, contents: nil) else {
            throw CaptureFailure("cannot create \(path)")
        }
    }
    guard let handle = FileHandle(forWritingAtPath: path) else {
        throw CaptureFailure("cannot open \(path) for writing")
    }
    return handle
}

// ---------------------------------------------------------------- system audio

func runCapture(seconds: Double, sink: AudioSink) async throws {
    let content: SCShareableContent
    do {
        content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    } catch {
        throw CaptureFailure("permission denied: screen recording is not authorized (\(error.localizedDescription))")
    }
    guard let display = content.displays.first else {
        throw CaptureFailure("permission denied: no shareable display")
    }

    let filter = SCContentFilter(display: display, excludingWindows: [])
    let config = SCStreamConfiguration()
    config.width = 2
    config.height = 2
    config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
    config.queueDepth = 8
    config.capturesAudio = true
    config.sampleRate = 48000
    config.channelCount = 1
    config.excludesCurrentProcessAudio = true

    let stream = SCStream(filter: filter, configuration: config, delegate: nil)
    do {
        try stream.addStreamOutput(sink, type: .audio, sampleHandlerQueue: DispatchQueue(label: "capture.audio", qos: .userInitiated))
    } catch {
        throw CaptureFailure("cannot attach audio output: \(error.localizedDescription)")
    }
    do {
        try await stream.startCapture()
    } catch {
        throw CaptureFailure("permission denied: startCapture failed (\(error.localizedDescription))")
    }

    let target = Int(seconds * 48000)
    let deadline = Date().addingTimeInterval(seconds + 3.0)
    while sink.frames < target && Date() < deadline {
        try? await Task.sleep(nanoseconds: 20_000_000)
    }
    // Give the stream a moment to flush whatever is already in flight.
    try? await Task.sleep(nanoseconds: 80_000_000)
    try? await stream.stopCapture()
}

// ---------------------------------------------------------------- microphone

/// Number of audio input devices the system reports. Needs no permission: the
/// list is metadata, the samples are what TCC protects.
func inputDeviceCount() -> Int {
    let discovery = AVCaptureDevice.DiscoverySession(
        deviceTypes: [.microphone],
        mediaType: .audio,
        position: .unspecified)
    if !discovery.devices.isEmpty { return discovery.devices.count }

    // Some virtual devices (loopback drivers) never show up in the AVCapture
    // list but do expose HAL input channels, so count those too.
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDevices,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(
        AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else { return 0 }
    let count = Int(size) / MemoryLayout<AudioDeviceID>.size
    if count == 0 { return 0 }
    var ids = [AudioDeviceID](repeating: 0, count: count)
    guard AudioObjectGetPropertyData(
        AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &ids) == noErr else { return 0 }

    var usable = 0
    for id in ids {
        var input = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyStreamConfiguration,
            mScope: kAudioObjectPropertyScopeInput,
            mElement: kAudioObjectPropertyElementMain)
        var listSize: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(id, &input, 0, nil, &listSize) == noErr, listSize > 0 else { continue }
        let raw = UnsafeMutableRawPointer.allocate(byteCount: Int(listSize), alignment: 16)
        defer { raw.deallocate() }
        guard AudioObjectGetPropertyData(id, &input, 0, nil, &listSize, raw) == noErr else { continue }
        let list = UnsafeMutableAudioBufferListPointer(raw.assumingMemoryBound(to: AudioBufferList.self))
        var channels = 0
        for buffer in list { channels += Int(buffer.mNumberChannels) }
        if channels > 0 { usable += 1 }
    }
    return usable
}

func runMicCapture(seconds: Double, sink: AudioSink) async throws {
    guard inputDeviceCount() > 0 else {
        throw CaptureFailure("no-input-device: this Mac has no audio input device")
    }
    let granted = await AVCaptureDevice.requestAccess(for: .audio)
    guard granted else {
        throw CaptureFailure("permission denied: microphone is not authorized")
    }

    let engine = AVAudioEngine()
    let input = engine.inputNode
    let inFormat = input.inputFormat(forBus: 0)
    guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else {
        throw CaptureFailure("no-input-device: the default input device has no input channels")
    }
    guard let outFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48000, channels: 1, interleaved: false),
          let converter = AVAudioConverter(from: inFormat, to: outFormat) else {
        throw CaptureFailure("cannot build the 48 kHz mono converter")
    }
    let ratio = 48000.0 / inFormat.sampleRate
    let debug = ProcessInfo.processInfo.environment["AUDITID_CAPTURE_DEBUG"] == "1"
    if debug {
        let line = "debug: mic rate=\(inFormat.sampleRate) ch=\(inFormat.channelCount)\n"
        FileHandle.standardError.write(Data(line.utf8))
    }

    input.installTap(onBus: 0, bufferSize: 4800, format: inFormat) { buffer, _ in
        // Devices are rarely 48 kHz (44.1 kHz, 16 kHz USB mics), so resample to
        // the 48 kHz mono the fingerprinter expects instead of rejecting them.
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 2048
        guard let converted = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: capacity) else { return }
        var delivered = false
        var error: NSError?
        let status = converter.convert(to: converted, error: &error) { _, outStatus in
            if delivered {
                outStatus.pointee = .noDataNow
                return nil
            }
            delivered = true
            outStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, converted.frameLength > 0,
              let channel = converted.floatChannelData?[0] else { return }
        sink.append(Data(bytes: channel, count: Int(converted.frameLength) * 4))
    }

    engine.prepare()
    do {
        try engine.start()
    } catch {
        input.removeTap(onBus: 0)
        throw CaptureFailure("permission denied: microphone start failed (\(error.localizedDescription))")
    }

    let target = Int(seconds * 48000)
    let deadline = Date().addingTimeInterval(seconds + 3.0)
    while sink.frames < target && Date() < deadline {
        try? await Task.sleep(nanoseconds: 20_000_000)
    }
    try? await Task.sleep(nanoseconds: 80_000_000)
    input.removeTap(onBus: 0)
    engine.stop()
}

// ---------------------------------------------------------------- entry point

var secondsArgument: String?
var outputPath = "/dev/null"
var source = "system"
var devicesOnly = false

var index = 1
let arguments = CommandLine.arguments
while index < arguments.count {
    let argument = arguments[index]
    if argument == "--source" {
        if index + 1 < arguments.count { source = arguments[index + 1] }
        index += 2
        continue
    }
    if argument == "--devices" {
        devicesOnly = true
        index += 1
        continue
    }
    if argument.hasPrefix("--") {
        index += 1
        continue
    }
    if secondsArgument == nil {
        secondsArgument = argument
    } else if outputPath == "/dev/null" {
        outputPath = argument
    }
    index += 1
}

if devicesOnly {
    print("MIC \(inputDeviceCount())")
    fflush(stdout)
    exit(0)
}

let seconds = max(0.5, min(30.0, Double(secondsArgument ?? "") ?? 5.0))
let useMic = source == "mic" || source == "microphone" || source == "external"

var handle: FileHandle
do {
    handle = try makeOutputStream(outputPath)
} catch {
    print("ERR \(error)")
    fflush(stdout)
    exit(1)
}

print("CAPTURING \(String(format: "%.1f", seconds))")
fflush(stdout)

let sink = AudioSink(handle: handle)
let done = DispatchSemaphore(value: 0)
let failure = NSMutableArray()

Task.detached {
    do {
        if useMic {
            try await runMicCapture(seconds: seconds, sink: sink)
        } else {
            try await runCapture(seconds: seconds, sink: sink)
        }
    } catch {
        failure.add(String(describing: error))
    }
    done.signal()
}
done.wait()

let frames = sink.frames
try? handle.synchronize()
try? handle.close()

if let reason = failure.firstObject as? String {
    print("ERR \(reason)")
    fflush(stdout)
    exit(1)
}
print("BYTES \(frames * 4)")
fflush(stdout)
exit(0)
