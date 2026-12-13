import CoreBluetooth
import Foundation

struct FoundAdapter: Identifiable, Equatable {
    let id: UUID
    let name: String
    var rssi: Int
}

enum ElmError: LocalizedError {
    case bluetoothOff, notFound, timeout, notAdapter, disconnected, busy

    var errorDescription: String? {
        switch self {
        case .bluetoothOff: return String(localized: "Bluetooth is off or not allowed for Ocean Live.")
        case .notFound: return String(localized: "Adapter not found. Make sure it's plugged in and the car is on.")
        case .timeout: return String(localized: "The adapter didn't respond.")
        case .notAdapter: return String(localized: "This doesn't look like an OBD adapter.")
        case .disconnected: return String(localized: "Adapter disconnected.")
        case .busy: return String(localized: "The adapter is busy.")
        }
    }
}

/// Talks to an ELM327-style Bluetooth LE OBD adapter (vLinker, OBDLink CX,
/// generic clones). Finds the adapter's UART service by looking for a
/// characteristic pair that can notify and be written, so it doesn't depend on
/// any one vendor's UUIDs. All CoreBluetooth callbacks arrive on the main queue.
@MainActor
final class ElmTransport: NSObject {
    private var central: CBCentralManager!
    private var peripheral: CBPeripheral?
    private var writeChar: CBCharacteristic?
    private var notifyChar: CBCharacteristic?
    private var writeType: CBCharacteristicWriteType = .withResponse
    private var pendingServices = 0
    /// Reading a service's characteristics failed during setup: a link problem, not a sign of the wrong device.
    private var characteristicsFailed = false

    private var poweredOnWaiters: [CheckedContinuation<Void, Error>] = []
    private var connectWaiter: CheckedContinuation<Void, Error>?
    private var connectToken = UUID()
    private var reply: CheckedContinuation<String, Error>?
    private var replyToken = UUID()
    private var buffer = ""
    /// A command timed out: its late reply, or the "STOPPED" the next command's first byte would cause, may still
    /// come in. The next send() first lets the adapter settle, so that reply isn't taken as the next command's.
    private var stale = false
    /// Settling after a timeout: incoming data is thrown away, and no command may be sent.
    private var draining = false
    private var drainSawPrompt = false
    private var drainLastData = Date()

    private var onFound: (@MainActor (FoundAdapter) -> Void)?
    var onDisconnected: (@MainActor () -> Void)?

    private static let standardServices: Set<String> = ["1800", "1801", "180A", "180F"]

    override init() {
        super.init()
        central = CBCentralManager(delegate: self, queue: nil)
    }

    var connected: Bool { writeChar != nil }
    /// The adapter the link is open to, if any.
    var connectedId: UUID? { connected ? peripheral?.identifier : nil }
    /// Bluetooth is on and Ocean Live may use it.
    var poweredOn: Bool { central.state == .poweredOn }

    private func waitForPoweredOn() async throws {
        switch central.state {
        case .poweredOn: return
        case .unknown, .resetting:
            try await withCheckedThrowingContinuation { poweredOnWaiters.append($0) }
        default: throw ElmError.bluetoothOff
        }
    }

    func startScan(onFound: @escaping @MainActor (FoundAdapter) -> Void) async throws {
        try await waitForPoweredOn()
        self.onFound = onFound
        central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
    }

    func stopScan() {
        onFound = nil
        if central.state == .poweredOn { central.stopScan() }
    }

    func connect(id: UUID) async throws {
        stopScan()
        try await waitForPoweredOn()
        guard let p = central.retrievePeripherals(withIdentifiers: [id]).first else { throw ElmError.notFound }
        peripheral = p
        p.delegate = self
        let token = UUID()
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            connectWaiter = c
            connectToken = token
            central.connect(p)
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                if self.connectToken == token { self.failConnect(ElmError.timeout) }
            }
        }
    }

    /// Sends one command and waits for the ELM327 ">" prompt.
    func send(_ command: String, timeout: Double = 4) async throws -> String {
        guard peripheral != nil, writeChar != nil else { throw ElmError.disconnected }
        guard reply == nil, !draining else { throw ElmError.busy }
        if stale, let p = peripheral, let c = writeChar { await resync(p, c) }
        guard let p = peripheral, let c = writeChar else { throw ElmError.disconnected }
        guard reply == nil, !draining else { throw ElmError.busy }
        let token = UUID()
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<String, Error>) in
            buffer = ""
            reply = cont
            replyToken = token
            p.writeValue(Data("\(command)\r".utf8), for: c, type: writeType)
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                if self.replyToken == token, let pending = self.reply {
                    self.reply = nil
                    self.stale = true
                    pending.resume(throwing: ElmError.timeout)
                }
            }
        }
    }

    /// Brings the adapter back in step after a command timed out. Sends ATI (harmless: it only reports the
    /// adapter's version and puts nothing on the car's network; never a bare return, which would repeat the last
    /// command) and throws away everything that comes in until a ">" has been followed by a short quiet spell:
    /// the timed-out command's late reply, a "STOPPED" if ATI interrupted it, and ATI's own reply.
    private func resync(_ p: CBPeripheral, _ c: CBCharacteristic) async {
        draining = true
        drainSawPrompt = false
        drainLastData = Date()
        buffer = ""
        p.writeValue(Data("ATI\r".utf8), for: c, type: writeType)
        let start = Date()
        while peripheral === p, !Task.isCancelled, Date().timeIntervalSince(start) < 2 {
            if drainSawPrompt, Date().timeIntervalSince(drainLastData) >= 0.3 { break }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        draining = false
        stale = false
        buffer = ""
    }

    func initialize(_ commands: [String] = Elm.initCommands) async throws {
        for command in commands {
            guard command == "ATZ" else {
                _ = try await send(command, timeout: 4)
                continue
            }
            var retried = false
            do {
                _ = try await send(command, timeout: 6)
            } catch ElmError.timeout {
                // An adapter just woken up can miss the first reset: one more try, and nothing else is tried again.
                // A late answer to the first reset that comes in this pause, with nothing waiting, is dropped.
                try await Task.sleep(nanoseconds: 1_000_000_000)
                _ = try await send(command, timeout: 6)
                retried = true
            }
            // After a second reset, let it finish first: a late answer from either one must not be taken as the
            // answer to the next command, or echo could stay on.
            try await Task.sleep(nanoseconds: retried ? 1_500_000_000 : 300_000_000)
        }
    }

    /// Ends everything still waiting: a connect (also one waiting for Bluetooth to come on) and a command.
    /// Used by the time limit of a quick 12V check, so it can always end.
    func abandon() {
        let waiters = poweredOnWaiters
        poweredOnWaiters = []
        for w in waiters { w.resume(throwing: ElmError.timeout) }
        disconnect()
    }

    func disconnect() {
        stopScan()
        let p = peripheral
        teardown(ElmError.disconnected)
        if let p { central.cancelPeripheralConnection(p) }
    }

    private func teardown(_ error: Error) {
        stale = false // a new link starts in step: it is set up from scratch
        writeChar = nil
        notifyChar = nil
        peripheral = nil
        failConnect(error)
        if let pending = reply {
            reply = nil
            pending.resume(throwing: error)
        }
    }

    private func failConnect(_ error: Error) {
        if let waiter = connectWaiter {
            connectWaiter = nil
            waiter.resume(throwing: error)
            if let p = peripheral, writeChar == nil {
                central.cancelPeripheralConnection(p)
            }
        }
    }

    private func finishConnect() {
        if let waiter = connectWaiter {
            connectWaiter = nil
            waiter.resume()
        }
    }

    private func onData(_ data: Data) {
        buffer += String(decoding: data, as: UTF8.self)
        if draining {
            drainLastData = Date()
            if buffer.contains(">") {
                drainSawPrompt = true
                buffer = ""
            }
            return
        }
        if let end = buffer.firstIndex(of: ">") {
            let text = String(buffer[..<end])
            buffer = ""
            if let pending = reply {
                reply = nil
                pending.resume(returning: text)
            }
        }
    }

    // MARK: Delegate handling (main actor)

    fileprivate func handleState(_ state: CBManagerState) {
        let waiters = poweredOnWaiters
        poweredOnWaiters = []
        for w in waiters {
            if state == .poweredOn { w.resume() } else { w.resume(throwing: ElmError.bluetoothOff) }
        }
        if state != .poweredOn, peripheral != nil {
            let wasConnected = connected
            teardown(ElmError.bluetoothOff)
            if wasConnected { onDisconnected?() }
        }
    }

    fileprivate func handleDiscovered(_ p: CBPeripheral, advertisementName: String?, rssi: Int) {
        guard let onFound, let name = advertisementName ?? p.name, !name.isEmpty else { return }
        onFound(FoundAdapter(id: p.identifier, name: name, rssi: rssi))
    }

    fileprivate func handleConnected(_ p: CBPeripheral) {
        guard p == peripheral else { return }
        p.discoverServices(nil)
    }

    fileprivate func handleDisconnected(_ p: CBPeripheral) {
        guard p == peripheral else { return }
        let wasConnected = connected
        teardown(ElmError.disconnected)
        if wasConnected { onDisconnected?() }
    }

    fileprivate func handleServices(_ p: CBPeripheral, error: Error?) {
        guard p == peripheral else { return }
        if error != nil {
            // The link failed while it was being set up: the same as never reaching the adapter.
            failConnect(ElmError.disconnected)
            return
        }
        let services = (p.services ?? []).filter { !Self.standardServices.contains($0.uuid.uuidString.uppercased()) }
        if services.isEmpty {
            failConnect(ElmError.notAdapter)
            return
        }
        pendingServices = services.count
        characteristicsFailed = false
        for s in services { p.discoverCharacteristics(nil, for: s) }
    }

    fileprivate func handleCharacteristics(_ p: CBPeripheral, error: Error?) {
        guard p == peripheral, connectWaiter != nil else { return }
        if error != nil { characteristicsFailed = true }
        pendingServices -= 1
        guard pendingServices <= 0 else { return }

        for service in p.services ?? [] where !Self.standardServices.contains(service.uuid.uuidString.uppercased()) {
            let chars = service.characteristics ?? []
            let notify = chars.first { $0.properties.contains(.notify) || $0.properties.contains(.indicate) }
            let write = chars.first { $0.properties.contains(.writeWithoutResponse) }
                ?? chars.first { $0.properties.contains(.write) }
            if let notify, let write {
                notifyChar = notify
                writeType = write.properties.contains(.writeWithoutResponse) ? .withoutResponse : .withResponse
                p.setNotifyValue(true, for: notify)
                pendingWrite = write
                return
            }
        }
        // No usable pair. If a service couldn't be read, the link failed while it was being set up: the same as
        // never reaching the adapter.
        failConnect(characteristicsFailed ? ElmError.disconnected : ElmError.notAdapter)
    }

    private var pendingWrite: CBCharacteristic?

    fileprivate func handleNotifyState(_ p: CBPeripheral, characteristic: CBCharacteristic, error: Error?) {
        guard p == peripheral, characteristic == notifyChar else { return }
        if error != nil || !characteristic.isNotifying {
            // It has the adapter's characteristics but the link didn't take the subscription: a link problem.
            failConnect(ElmError.disconnected)
            return
        }
        writeChar = pendingWrite
        finishConnect()
    }

    fileprivate func handleValue(_ p: CBPeripheral, characteristic: CBCharacteristic) {
        guard p == peripheral, let data = characteristic.value else { return }
        onData(data)
    }
}

extension ElmTransport: CBCentralManagerDelegate {
    nonisolated func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let state = central.state
        MainActor.assumeIsolated { self.handleState(state) }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                                    advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String
        let rssi = RSSI.intValue
        MainActor.assumeIsolated { self.handleDiscovered(peripheral, advertisementName: name, rssi: rssi) }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        MainActor.assumeIsolated { self.handleConnected(peripheral) }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        MainActor.assumeIsolated { self.handleDisconnected(peripheral) }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        MainActor.assumeIsolated { self.handleDisconnected(peripheral) }
    }
}

extension ElmTransport: CBPeripheralDelegate {
    nonisolated func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        MainActor.assumeIsolated { self.handleServices(peripheral, error: error) }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        MainActor.assumeIsolated { self.handleCharacteristics(peripheral, error: error) }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        MainActor.assumeIsolated { self.handleNotifyState(peripheral, characteristic: characteristic, error: error) }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        MainActor.assumeIsolated { self.handleValue(peripheral, characteristic: characteristic) }
    }
}
