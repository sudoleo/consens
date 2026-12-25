/// The one part of the simulator beside a chat that Node cannot do
/// (connect/simulator.mjs): the picture of a booted iOS simulator, fingers and
/// keys on it, and what stands on its screen.
///
/// Apple offers no public way to any of this. Xcode's own Simulator uses the
/// frameworks CoreSimulator and SimulatorKit for it, and so does this file. It
/// links neither: they lie elsewhere with every Xcode, so everything goes
/// through the Objective-C runtime, and what is missing there is said instead of
/// crashing. The program on the computer compiles this file with the person's
/// own Xcode, without which there is no simulator anyway.
///
/// Usage: simulator <udid> <developer dir>. It reads one JSON object per line
/// and writes messages: length (4 bytes, big-endian), kind (1 byte), content.
/// Kind 1 is a picture with a JSON header in front (2 bytes for its length),
/// kind 2 is JSON. It ends when its input closes.
import AppKit
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import IOSurface
import VideoToolbox

setvbuf(stdout, nil, _IOFBF, 0)
signal(SIGPIPE, SIG_IGN)

struct Failure: Error { let code: String }

// MARK: - What goes out

final class Out: @unchecked Sendable {
    private let queue = DispatchQueue(label: "out", qos: .userInteractive)

    private func write(_ kind: UInt8, _ parts: [Data]) {
        queue.async {
            var message = Data(capacity: 5 + parts.reduce(0) { $0 + $1.count })
            withUnsafeBytes(of: UInt32(1 + parts.reduce(0) { $0 + $1.count }).bigEndian) { message.append(contentsOf: $0) }
            message.append(kind)
            parts.forEach { message.append($0) }
            message.withUnsafeBytes { bytes in
                var at = 0
                while at < bytes.count {
                    let done = Darwin.write(1, bytes.baseAddress! + at, bytes.count - at)
                    if done < 0, errno == EINTR { continue }
                    if done <= 0 { exit(0) }
                    at += done
                }
            }
        }
    }

    func say(_ words: [String: Any]) {
        if let data = try? JSONSerialization.data(withJSONObject: words) { write(2, [data]) }
    }

    func show(_ header: [String: Any], _ picture: Data) {
        guard let head = try? JSONSerialization.data(withJSONObject: header) else { return }
        var size = Data()
        withUnsafeBytes(of: UInt16(head.count).bigEndian) { size.append(contentsOf: $0) }
        write(1, [size, head, picture])
    }

    func end(_ code: String) -> Never {
        say(["t": "end", "code": code])
        queue.sync {}
        exit(1)
    }
}
let out = Out()

// MARK: - The device

typealias ErrorPointer = AutoreleasingUnsafeMutablePointer<NSError?>

func object(_ target: NSObject, _ name: String) -> NSObject? {
    let selector = NSSelectorFromString(name)
    guard target.responds(to: selector) else { return nil }
    return target.perform(selector)?.takeUnretainedValue() as? NSObject
}

func way<T>(_ target: NSObject, _ name: String, as type: T.Type) -> (T, Selector)? {
    let selector = NSSelectorFromString(name)
    guard target.responds(to: selector), let found = target.method(for: selector) else { return nil }
    return (unsafeBitCast(found, to: type), selector)
}

func symbol<T>(_ name: String, as type: T.Type) -> T? {
    // RTLD_DEFAULT, which Swift does not know.
    guard let found = dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) else { return nil }
    return unsafeBitCast(found, to: type)
}

func findDevice(_ udid: String, developer: String) throws -> NSObject {
    for path in [
        "/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
        "\(developer)/../SharedFrameworks/SimulatorKit.framework/SimulatorKit",
        "\(developer)/Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit",
    ] { _ = dlopen(path, RTLD_NOW) }
    typealias Shared = @convention(c) (AnyObject, Selector, NSString, ErrorPointer) -> AnyObject?
    typealias Set = @convention(c) (AnyObject, Selector, ErrorPointer) -> AnyObject?
    var error: NSError?
    let shared = NSSelectorFromString("sharedServiceContextForDeveloperDir:error:")
    guard let type: AnyClass = NSClassFromString("SimServiceContext"), let found = class_getClassMethod(type, shared),
          let context = unsafeBitCast(method_getImplementation(found), to: Shared.self)(type, shared, developer as NSString, &error) as? NSObject,
          let (set, selector) = way(context, "defaultDeviceSetWithError:", as: Set.self),
          let devices = (set(context, selector, &error) as? NSObject)?.value(forKey: "devices") as? [NSObject]
    else { throw Failure(code: "unknown_xcode") }
    guard let device = devices.first(where: { ($0.value(forKey: "UDID") as? NSUUID)?.uuidString == udid }) else { throw Failure(code: "no_device") }
    return device
}

// MARK: - Its picture

@objc protocol Display {
    @objc(registerScreenCallbacksWithUUID:callbackQueue:frameCallback:surfacesChangedCallback:propertiesChangedCallback:)
    func register(uuid: UUID, queue: DispatchQueue, frame: @convention(block) @escaping () -> Void, surfaces: @convention(block) @escaping () -> Void, properties: @convention(block) @escaping () -> Void)
}

/// What somebody wants to see of it. Without `video` each picture is a JPEG of its own.
struct Wish: Equatable {
    var on = false
    var video = false
    var width = 0
    var fps = 60
    var bits = 6_000_000
    var quality = 0.7
}

final class Camera: @unchecked Sendable {
    /// Pictures on their way. The next one waits for the first of them to be seen, and is then the newest.
    private static let flying = 3
    /// What stands still is said again, for each time the encoder has more to give to it.
    private static let settle: [Double] = [0.12, 0.35, 0.8]

    private let queue: DispatchQueue
    private let device: NSObject
    private let native: CGSize
    private var displays: [NSObject] = []
    private var tokens: [UUID] = []
    private var wish = Wish()
    private var under = 0
    private var sent: UInt64 = 0
    private var last = 0.0
    private var seed: UInt32 = 0
    private var surfaceID: UInt32 = 0
    private var dirty = false
    private var due = false
    private var fresh = true
    private var stills = 0
    private var stillTurn = 0
    private var pool: CVPixelBufferPool?
    private var poolSize = CGSize.zero
    private var transfer: VTPixelTransferSession?
    private var encoder: VTCompressionSession?

    init(device: NSObject, queue: DispatchQueue) throws {
        (self.device, self.queue) = (device, queue)
        typealias Size = @convention(c) (AnyObject, Selector) -> CGSize
        guard let type = object(device, "deviceType"), let (size, selector) = way(type, "mainScreenSize", as: Size.self) else { throw Failure(code: "unknown_xcode") }
        native = size(type, selector)
        VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &transfer)
        if let transfer { VTSessionSetProperty(transfer, key: kVTPixelTransferPropertyKey_ScalingMode, value: kVTScalingMode_Normal) }
        try wire()
    }

    var size: CGSize { native }

    /// The device offers several displays, and which one is its screen shows only in the size of what it draws.
    private func wire() throws {
        guard let io = object(device, "io") else { throw Failure(code: "not_booted") }
        _ = object(io, "updateIOPorts")
        guard let ports = io.value(forKey: "deviceIOPorts") as? [NSObject] else { throw Failure(code: "unknown_xcode") }
        displays = ports.compactMap { port in
            guard let name = object(port, "portIdentifier"), "\(name)" == "com.apple.framebuffer.display", let display = object(port, "descriptor"),
                  display.responds(to: NSSelectorFromString("framebufferSurface")), display.responds(to: #selector(Display.register)) else { return nil }
            return display
        }
        guard !displays.isEmpty else { throw Failure(code: "not_booted") }
        for display in displays {
            let changed: @convention(block) () -> Void = { [weak self] in self?.changed() }
            let nothing: @convention(block) () -> Void = {}
            // Only with somebody registered does the simulator draw into a surface at all.
            (display as AnyObject).register(uuid: UUID(), queue: queue, frame: changed, surfaces: changed, properties: nothing)
        }
    }

    private func surface() -> IOSurface? {
        var best: IOSurface?
        for display in displays {
            guard let found = display.perform(NSSelectorFromString("framebufferSurface"))?.takeUnretainedValue() else { continue }
            let one = unsafeBitCast(found, to: IOSurface.self)
            let (width, height) = (CGFloat(IOSurfaceGetWidth(one)), CGFloat(IOSurfaceGetHeight(one)))
            if (width == native.width && height == native.height) || (width == native.height && height == native.width) { return one }
            if best == nil || IOSurfaceGetWidth(one) > IOSurfaceGetWidth(best!) { best = one }
        }
        return best
    }

    func want(_ new: Wish) {
        if new.video != wish.video || new.width != wish.width || new.bits != wish.bits || new.fps != wish.fps { drop() }
        // Whoever was on the way to what was shown before is not waited for.
        under = 0
        wish = new
        again()
    }

    /// Somebody has come or lost a picture: the next one has to stand for itself.
    func again() {
        fresh = true
        touch()
    }

    func seen(_ count: Int) {
        under = max(0, under - count)
        if dirty { take() }
    }

    private func changed() {
        guard wish.on, let now = surface() else { return }
        // The simulator also calls when it drew the same once more.
        if IOSurfaceGetSeed(now) == seed, IOSurfaceGetID(now) == surfaceID {
            // Its call can come a moment before the count goes up.
            queue.asyncAfter(deadline: .now() + 0.004) { [weak self] in
                guard let self, let now = self.surface(), IOSurfaceGetSeed(now) != self.seed || IOSurfaceGetID(now) != self.surfaceID else { return }
                self.touch()
            }
            return
        }
        touch()
    }

    private func touch() {
        dirty = true
        stills = 0
        stillTurn += 1
        take()
    }

    private func take() {
        guard wish.on, dirty, !due, under < Self.flying else { return }
        let wait = last + 1 / Double(max(1, wish.fps)) - ProcessInfo.processInfo.systemUptime
        if wait > 0.001 {
            due = true
            queue.asyncAfter(deadline: .now() + wait) { [weak self] in
                self?.due = false
                self?.take()
            }
            return
        }
        guard let now = surface(), let copy = scaled(now) else { return }
        dirty = false
        (seed, surfaceID) = (IOSurfaceGetSeed(now), IOSurfaceGetID(now))
        last = ProcessInfo.processInfo.systemUptime
        deliver(copy)
        settle(copy)
    }

    /// At rest the picture gets sharp.
    private func settle(_ picture: CVPixelBuffer) {
        guard wish.video, stills < Self.settle.count else { return }
        let turn = stillTurn
        queue.asyncAfter(deadline: .now() + Self.settle[stills]) { [weak self] in
            guard let self, self.stillTurn == turn, !self.dirty, self.wish.on, self.under < Self.flying else { return }
            self.stills += 1
            self.deliver(picture)
            self.settle(picture)
        }
    }

    /// A copy of its own: the simulator goes on drawing into the surface.
    private func scaled(_ surface: IOSurface) -> CVPixelBuffer? {
        var wrapped: Unmanaged<CVPixelBuffer>?
        guard CVPixelBufferCreateWithIOSurface(nil, surface, nil, &wrapped) == kCVReturnSuccess, let source = wrapped?.takeRetainedValue(), let transfer else { return nil }
        let (width, height) = (IOSurfaceGetWidth(surface), IOSurfaceGetHeight(surface))
        let scale = wish.width > 0 ? min(1, Double(wish.width) / Double(width)) : 1
        // The encoder takes even numbers only.
        let size = CGSize(width: Int(Double(width) * scale / 2) * 2, height: Int(Double(height) * scale / 2) * 2)
        if pool == nil || size != poolSize {
            drop()
            pool = nil
            poolSize = size
            CVPixelBufferPoolCreate(nil, nil, [
                kCVPixelBufferWidthKey: Int(size.width), kCVPixelBufferHeightKey: Int(size.height),
                kCVPixelBufferPixelFormatTypeKey: wish.video ? kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange : kCVPixelFormatType_32BGRA,
                kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
            ] as CFDictionary, &pool)
        }
        var copy: CVPixelBuffer?
        guard let pool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &copy) == kCVReturnSuccess, let copy else { return nil }
        guard VTPixelTransferSessionTransferImage(transfer, from: source, to: copy) == noErr else { return nil }
        return copy
    }

    private func drop() {
        if let encoder { VTCompressionSessionInvalidate(encoder) }
        encoder = nil
        pool = nil
        fresh = true
    }

    private func deliver(_ picture: CVPixelBuffer) {
        let (width, height) = (CVPixelBufferGetWidth(picture), CVPixelBufferGetHeight(picture))
        guard wish.video else {
            guard let data = jpeg(picture, quality: wish.quality) else { return }
            under += 1
            out.show(["w": width, "h": height, "key": true], data)
            return
        }
        if encoder == nil { encoder = session(width, height) }
        guard let encoder else {
            wish.video = false
            out.say(["t": "no_video"])
            drop()
            touch()
            return
        }
        under += 1
        sent += 1
        let options = fresh ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
        fresh = false
        let time = CMTime(value: CMTimeValue(ProcessInfo.processInfo.systemUptime * 1_000_000), timescale: 1_000_000)
        let status = VTCompressionSessionEncodeFrame(encoder, imageBuffer: picture, presentationTimeStamp: time, duration: .invalid, frameProperties: options, infoFlagsOut: nil) { [weak self] status, flags, sample in
            guard status == noErr, !flags.contains(.frameDropped), let sample, let said = Self.chunk(sample) else {
                self?.queue.async {
                    self?.fresh = true
                    self?.seen(1)
                }
                return
            }
            out.show(said.header.merging(["w": width, "h": height, "at": time.value]) { one, _ in one }, said.data)
        }
        if status != noErr {
            under -= 1
            drop()
        }
    }

    private func session(_ width: Int, _ height: Int) -> VTCompressionSession? {
        var made: VTCompressionSession?
        for quick in [true, false] {
            let kind = quick ? [kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true] as CFDictionary : nil
            if VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264, encoderSpecification: kind, imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &made) == noErr, made != nil { break }
        }
        guard let made else { return nil }
        for (key, value) in [
            (kVTCompressionPropertyKey_RealTime, true as CFTypeRef), (kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel),
            (kVTCompressionPropertyKey_AllowFrameReordering, false as CFTypeRef), (kVTCompressionPropertyKey_AverageBitRate, wish.bits as CFTypeRef),
            (kVTCompressionPropertyKey_ExpectedFrameRate, wish.fps as CFTypeRef), (kVTCompressionPropertyKey_MaxKeyFrameInterval, 36_000 as CFTypeRef),
        ] { VTSessionSetProperty(made, key: key, value: value) }
        VTCompressionSessionPrepareToEncodeFrames(made)
        return made
    }

    private static func chunk(_ sample: CMSampleBuffer) -> (header: [String: Any], data: Data)? {
        guard let block = CMSampleBufferGetDataBuffer(sample) else { return nil }
        var data = Data(count: CMBlockBufferGetDataLength(block))
        let count = data.count
        guard data.withUnsafeMutableBytes({ CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: count, destination: $0.baseAddress!) }) == noErr else { return nil }
        let marks = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]])?.first
        guard marks?[kCMSampleAttachmentKey_NotSync] as? Bool != true else { return (["key": false], data) }
        guard let format = CMSampleBufferGetFormatDescription(sample),
              let atoms = CMFormatDescriptionGetExtension(format, extensionKey: kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) as? [String: Any],
              let about = atoms["avcC"] as? Data, about.count > 3 else { return nil }
        let codec = "avc1." + about[1...3].map { String(format: "%02x", $0) }.joined()
        return (["key": true, "codec": codec, "about": about.base64EncodedString()], data)
    }

    /// One picture as it is now, beside those that somebody watches. `turned`: by how many quarters to the left it is drawn, for the device always gives it as if it stood upright.
    func still(longest: Double, quality: Double, turned: Int) -> (width: Int, height: Int, data: Data)? {
        var wrapped: Unmanaged<CVPixelBuffer>?
        var whole: CGImage?
        guard let now = surface(), CVPixelBufferCreateWithIOSurface(nil, now, nil, &wrapped) == kCVReturnSuccess, let source = wrapped?.takeRetainedValue() else { return nil }
        VTCreateCGImageFromCVPixelBuffer(source, options: nil, imageOut: &whole)
        guard let whole else { return nil }
        let scale = min(1, longest / Double(max(whole.width, whole.height)))
        let (width, height) = (Double(whole.width) * scale, Double(whole.height) * scale)
        let lies = turned % 2 != 0
        let size = (width: Int((lies ? height : width).rounded()), height: Int((lies ? width : height).rounded()))
        guard let space = CGColorSpace(name: CGColorSpace.sRGB), let paper = CGContext(data: nil, width: size.width, height: size.height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        paper.interpolationQuality = .high
        paper.translateBy(x: Double(size.width) / 2, y: Double(size.height) / 2)
        paper.rotate(by: Double(turned) * .pi / 2)
        paper.draw(whole, in: CGRect(x: -width / 2, y: -height / 2, width: width, height: height))
        guard let picture = paper.makeImage(), let data = jpeg(picture, quality: quality) else { return nil }
        return (size.width, size.height, data)
    }

    private func jpeg(_ picture: CVPixelBuffer, quality: Double) -> Data? {
        var image: CGImage?
        VTCreateCGImageFromCVPixelBuffer(picture, options: nil, imageOut: &image)
        return image.flatMap { jpeg($0, quality: quality) }
    }

    private func jpeg(_ image: CGImage, quality: Double) -> Data? {
        let data = NSMutableData()
        guard let target = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(target) ? data as Data : nil
    }
}

// MARK: - Fingers and keys

final class Hand {
    private typealias Touch = @convention(c) (UnsafePointer<CGPoint>, UnsafePointer<CGPoint>?, UInt32, Int32, CGFloat, CGFloat, UInt32) -> UnsafeMutableRawPointer?
    private typealias Key = @convention(c) (UInt32, UInt32) -> UnsafeMutableRawPointer?
    private typealias Button = @convention(c) (Int32, Int32, Int32) -> UnsafeMutableRawPointer?
    private typealias Send = @convention(c) (AnyObject, Selector, UnsafeMutableRawPointer, ObjCBool, AnyObject?, AnyObject?) -> Void

    private static let screen: UInt32 = 0x32
    private static let buttons: Int32 = 0x33
    private static let edges: [String: UInt32] = ["left": 1, "top": 2, "bottom": 3, "right": 4]

    private let device: NSObject
    private let queue: DispatchQueue
    private let client: NSObject
    private let touches: Touch
    private let keys: Key?
    private let presses: Button?

    init(device: NSObject, queue: DispatchQueue) throws {
        (self.device, self.queue) = (device, queue)
        typealias Make = @convention(c) (AnyObject, Selector, AnyObject, ErrorPointer) -> Unmanaged<AnyObject>?
        let selector = NSSelectorFromString("initWithDevice:error:")
        var error: NSError?
        guard let type: AnyClass = NSClassFromString("_TtC12SimulatorKit24SimDeviceLegacyHIDClient"), let make = class_getMethodImplementation(type, selector), let raw = class_createInstance(type, 0) as? NSObject,
              let touch = symbol("IndigoHIDMessageForMouseNSEvent", as: Touch.self) else { throw Failure(code: "unknown_xcode") }
        guard let made = unsafeBitCast(make, to: Make.self)(Unmanaged.passRetained(raw).takeUnretainedValue(), selector, device, &error)?.takeUnretainedValue() as? NSObject else { throw Failure(code: "not_booted") }
        client = made
        touches = touch
        keys = symbol("IndigoHIDMessageForKeyboardArbitrary", as: Key.self)
        presses = symbol("IndigoHIDMessageForButton", as: Button.self)
    }

    private func send(_ message: UnsafeMutableRawPointer?) {
        guard let message else { return }
        guard let (send, selector) = way(client, "sendWithMessage:freeWhenDone:completionQueue:completion:", as: Send.self) else {
            free(message)
            return
        }
        send(client, selector, message, true, nil, nil)
    }

    /// Places are parts of the screen from 0 to 1, as it stands upright.
    func touch(_ points: [CGPoint], down: Bool, edge: String = "") {
        guard var first = points.first else { return }
        // Moving is a press at another place. The function refuses the event that means it on the Mac.
        let event: Int32 = down ? 1 : 2
        if points.count > 1 {
            var second = points[1]
            send(touches(&first, &second, Self.screen, event, 1, 1, 0))
        } else {
            send(touches(&first, nil, Self.screen, event, 1, 1, Self.edges[edge] ?? 0))
        }
    }

    func key(_ usage: UInt32, down: Bool) { send(keys?(usage, down ? 1 : 2)) }

    func press(_ source: Int32, for time: Double = 0.05) {
        send(presses?(source, 1, Self.buttons))
        queue.asyncAfter(deadline: .now() + time) { [self] in send(presses?(source, 2, Self.buttons)) }
    }

    /// The press of a home button does not arrive in newer systems. Bringing the home screen to the front does the same.
    func home() {
        typealias Launch = @convention(c) (AnyObject, Selector, NSString, NSDictionary, UnsafeMutablePointer<pid_t>, ErrorPointer) -> ObjCBool
        let device = self.device
        DispatchQueue.global(qos: .userInitiated).async {
            guard let (launch, selector) = way(device, "launchApplicationWithID:options:pid:error:", as: Launch.self) else { return }
            var pid: pid_t = 0
            var error: NSError?
            _ = launch(device, selector, "com.apple.springboard", [:], &pid, &error)
        }
    }

    /// 1 upright, 2 upside down, 3 and 4 on its sides. It goes to the system the way Xcode's Simulator sends it.
    func turn(_ side: UInt32) -> Bool {
        typealias Lookup = @convention(c) (AnyObject, Selector, NSString, ErrorPointer) -> mach_port_t
        var error: NSError?
        guard (1...4).contains(side), let (lookup, selector) = way(device, "lookup:error:", as: Lookup.self) else { return false }
        let port = lookup(device, selector, "PurpleWorkspacePort", &error)
        guard port != 0 else { return false }
        var event = [UInt32](repeating: 0, count: 28)
        return event.withUnsafeMutableBytes { bytes in
            let base = bytes.baseAddress!
            let header = base.assumingMemoryBound(to: mach_msg_header_t.self)
            header.pointee.msgh_bits = mach_msg_bits_t(MACH_MSG_TYPE_COPY_SEND)
            header.pointee.msgh_size = 108
            header.pointee.msgh_remote_port = port
            header.pointee.msgh_id = 0x7B
            base.storeBytes(of: 50 | 0x20000, toByteOffset: 0x18, as: UInt32.self)
            base.storeBytes(of: 4, toByteOffset: 0x48, as: UInt32.self)
            base.storeBytes(of: side, toByteOffset: 0x4C, as: UInt32.self)
            return mach_msg_send(header) == KERN_SUCCESS
        }
    }

    func keyboard(connected: Bool) {
        typealias Connect = @convention(c) (AnyObject, Selector, ObjCBool, UInt8, ErrorPointer) -> ObjCBool
        var error: NSError?
        guard let (connect, selector) = way(device, "setHardwareKeyboardEnabled:keyboardType:error:", as: Connect.self) else { return }
        _ = connect(device, selector, ObjCBool(connected), 0, &error)
    }
}

// MARK: - What stands on it

/// The names and places of what is on the screen, as VoiceOver would read them.
/// The system's translator asks for every single one through this class, which
/// passes the question on to the simulator.
final class Reader: NSObject, @unchecked Sendable {
    private static let most = 400
    private static let step: CGFloat = 36
    private static let seconds = 6.0
    private let device: NSObject
    private let answers = DispatchQueue(label: "answers", qos: .userInitiated)
    private let token = UUID().uuidString
    private var translator: NSObject?
    private var until = Date.distantPast

    init(device: NSObject) {
        self.device = device
        super.init()
        guard dlopen("/System/Library/PrivateFrameworks/AccessibilityPlatformTranslation.framework/AccessibilityPlatformTranslation", RTLD_NOW) != nil,
              let type = NSClassFromString("AXPTranslator") as? NSObject.Type, let shared = type.perform(NSSelectorFromString("sharedInstance"))?.takeUnretainedValue() as? NSObject,
              ["setBridgeTokenDelegate:", "setSupportsDelegateTokens:", "setAccessibilityEnabled:"].allSatisfy({ shared.responds(to: NSSelectorFromString($0)) }) else { return }
        shared.setValue(self, forKey: "bridgeTokenDelegate")
        shared.setValue(true, forKey: "supportsDelegateTokens")
        shared.setValue(true, forKey: "accessibilityEnabled")
        translator = shared
    }

    func read() -> [String: Any]? {
        typealias Front = @convention(c) (AnyObject, Selector, UInt32, NSString) -> AnyObject?
        typealias At = @convention(c) (AnyObject, Selector, CGPoint, UInt32, NSString) -> AnyObject?
        until = Date().addingTimeInterval(Self.seconds)
        guard let translator, let (front, selector) = way(translator, "frontmostApplicationWithDisplayId:bridgeDelegateToken:", as: Front.self),
              let found = front(translator, selector, 0, token as NSString) as? NSObject, let app = element(found) else { return nil }
        let screen = app.accessibilityFrame()
        var parts: [[String: Any]] = []
        var known: [NSRect] = []
        var met = Set<ObjectIdentifier>()
        walk(app, screen, &parts, &known, &met, 0)
        // Lists and bars keep their content from the walk. A look at points where nothing was found yet brings it.
        if let (at, selector) = way(translator, "objectAtPoint:displayId:bridgeDelegateToken:", as: At.self), screen.width > 1 {
            for y in stride(from: Self.step / 2, to: screen.height, by: Self.step) {
                for x in stride(from: Self.step / 2, to: screen.width, by: Self.step * 1.5) where parts.count < Self.most && Date() < until {
                    let point = CGPoint(x: screen.minX + x, y: screen.minY + y)
                    guard !known.contains(where: { $0.contains(point) }), let hit = at(translator, selector, point, 0, token as NSString) as? NSObject, let one = element(hit) else { continue }
                    let frame = one.accessibilityFrame()
                    if known.contains(frame) { continue }
                    if frame.width >= screen.width, frame.height >= screen.height { continue }
                    walk(one, screen, &parts, &known, &met, 0)
                }
            }
        }
        var said: [String: Any] = ["w": screen.width, "h": screen.height, "parts": parts]
        if let name = text(app, "accessibilityLabel") { said["app"] = name }
        if found.responds(to: NSSelectorFromString("pid")), let pid = found.value(forKey: "pid") as? NSNumber { said["pid"] = pid }
        return said
    }

    private func element(_ translation: NSObject) -> NSAccessibilityElement? {
        typealias Turn = @convention(c) (AnyObject, Selector, AnyObject) -> AnyObject?
        translation.setValue(token, forKey: "bridgeDelegateToken")
        guard let translator, let (turn, selector) = way(translator, "macPlatformElementFromTranslation:", as: Turn.self) else { return nil }
        return turn(translator, selector, translation) as? NSAccessibilityElement
    }

    private func walk(_ one: NSAccessibilityElement, _ screen: NSRect, _ parts: inout [[String: Any]], _ known: inout [NSRect], _ met: inout Set<ObjectIdentifier>, _ depth: Int) {
        guard parts.count < Self.most, depth < 60, Date() < until, met.insert(ObjectIdentifier(one)).inserted else { return }
        // Each child comes with a translation of its own that does not know yet whom to ask.
        (one.value(forKey: "translation") as? NSObject)?.setValue(token, forKey: "bridgeDelegateToken")
        let frame = one.accessibilityFrame()
        let role = (text(one, "accessibilityRole") ?? "").replacingOccurrences(of: "AX", with: "")
        let children = (one.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
        let (label, value, id) = (text(one, "accessibilityLabel"), text(one, "accessibilityValue"), text(one, "accessibilityIdentifier"))
        let seen = frame.width > 0 && frame.height > 0 && frame.intersects(screen)
        if depth > 0 || role != "Application", seen, label != nil || value != nil || (children.isEmpty && role != "Group" && !role.isEmpty) {
            var part: [String: Any] = ["role": role, "x": frame.minX - screen.minX, "y": frame.minY - screen.minY, "w": frame.width, "h": frame.height, "depth": depth]
            if let label { part["label"] = label }
            if let value { part["value"] = value }
            if let id { part["id"] = id }
            if (one.value(forKey: "accessibilityEnabled") as? NSNumber)?.boolValue == false { part["off"] = true }
            parts.append(part)
        }
        if children.isEmpty, seen, role != "Group", frame.width * frame.height < screen.width * screen.height / 2 { known.append(frame) }
        for child in children { walk(child, screen, &parts, &known, &met, depth + 1) }
    }

    private func text(_ one: NSObject, _ key: String) -> String? {
        let value = one.value(forKey: key)
        let words = value as? String ?? (value as? NSAttributedString)?.string ?? (value as? NSNumber)?.stringValue ?? ""
        return words.isEmpty ? nil : String(words.prefix(300))
    }

    private static func nothing() -> AnyObject? {
        (NSClassFromString("AXPTranslatorResponse") as? NSObject.Type)?.perform(NSSelectorFromString("emptyResponse"))?.takeUnretainedValue()
    }

    @objc(accessibilityTranslationDelegateBridgeCallbackWithToken:)
    func bridge(token: String) -> AnyObject {
        let ask: @convention(block) (AnyObject?) -> AnyObject? = { [weak self] request in
            guard let self, let request else { return Self.nothing() }
            return self.ask(request)
        }
        return ask as AnyObject
    }

    private func ask(_ request: AnyObject) -> AnyObject? {
        typealias Ask = @convention(c) (AnyObject, Selector, AnyObject, DispatchQueue, AnyObject) -> Void
        final class Box { var value: AnyObject? }
        guard Date() < until, let (send, selector) = way(device, "sendAccessibilityRequestAsync:completionQueue:completionHandler:", as: Ask.self) else { return Self.nothing() }
        let (box, came) = (Box(), DispatchSemaphore(value: 0))
        let done: @convention(block) (AnyObject?) -> Void = { answer in
            box.value = answer
            came.signal()
        }
        send(device, selector, request, answers, done as AnyObject)
        return came.wait(timeout: .now() + 2) == .success ? box.value ?? Self.nothing() : Self.nothing()
    }

    @objc(accessibilityTranslationConvertPlatformFrameToSystem:withToken:)
    func convert(rect: NSRect, withToken token: String) -> NSRect { rect }

    @objc(accessibilityTranslationRootParentWithToken:)
    func root(withToken token: String) -> AnyObject? { nil }
}

// MARK: - What comes in

guard CommandLine.arguments.count == 3 else { out.end("usage") }
let work = DispatchQueue(label: "work", qos: .userInteractive)
let reading = DispatchQueue(label: "reading", qos: .userInitiated)

do {
    let device = try findDevice(CommandLine.arguments[1], developer: CommandLine.arguments[2])
    guard device.value(forKey: "stateString") as? String == "Booted" else { throw Failure(code: "not_booted") }
    let camera = try Camera(device: device, queue: work)
    let hand = try Hand(device: device, queue: work)
    let reader = Reader(device: device)
    out.say(["t": "ready", "w": camera.size.width, "h": camera.size.height])

    func hear(_ said: [String: Any]) {
        let number = { (key: String) in (said[key] as? NSNumber)?.doubleValue ?? 0 }
        let place = { (x: String, y: String) in CGPoint(x: min(1, max(0, number(x))), y: min(1, max(0, number(y)))) }
        switch said["t"] as? String {
        case "want":
            camera.want(Wish(on: said["on"] as? Bool ?? false, video: said["video"] as? Bool ?? false, width: Int(number("width")), fps: Int(number("fps")), bits: Int(number("bits")), quality: number("quality")))
        case "seen": camera.seen(max(1, Int(number("count"))))
        case "again": camera.again()
        case "still":
            guard let one = camera.still(longest: number("longest"), quality: number("quality"), turned: Int(number("turned"))) else { return out.say(["t": "no_still", "id": said["id"] ?? 0]) }
            out.show(["still": said["id"] ?? 0, "w": one.width, "h": one.height], one.data)
        case "touch":
            hand.touch([place("x", "y")] + (said["x2"] != nil ? [place("x2", "y2")] : []), down: said["down"] as? Bool ?? false, edge: said["edge"] as? String ?? "")
        case "key": hand.key(UInt32(max(0, min(0xFFFF, number("usage")))), down: said["down"] as? Bool ?? false)
        case "press":
            switch said["button"] as? String {
            case "home": hand.home()
            case "lock": hand.press(1)
            case "siri": hand.press(0x400002, for: 0.3)
            case "keyboard": hand.press(0x3F0)
            case "switcher":
                hand.press(0)
                work.asyncAfter(deadline: .now() + 0.15) { hand.press(0) }
            default: break
            }
        case "turn": out.say(["t": "turned", "id": said["id"] ?? 0, "done": hand.turn(UInt32(max(0, min(9, number("way")))))])
        case "keyboard": hand.keyboard(connected: said["connected"] as? Bool ?? true)
        case "read":
            let id = said["id"] ?? 0
            // On a queue of its own, for a full screen takes a second and fingers go on meanwhile.
            reading.async { out.say((reader.read() ?? [:]).merging(["t": "screen", "id": id]) { _, own in own }) }
        default: break
        }
    }

    Thread.detachNewThread {
        while let line = readLine() {
            guard let said = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { continue }
            work.async { hear(said) }
        }
        exit(0)
    }
    // A device that is shut down says nothing. Its picture would stand there for ever.
    let watch = DispatchSource.makeTimerSource(queue: .global())
    watch.schedule(deadline: .now() + 2, repeating: 2)
    watch.setEventHandler { if device.value(forKey: "stateString") as? String != "Booted" { out.end("shut_down") } }
    watch.resume()
    withExtendedLifetime((camera, hand, reader, watch)) { dispatchMain() }
} catch {
    out.end((error as? Failure)?.code ?? "unknown_xcode")
}
