#if SECURITY_ACCESS // Off in every build: see SECURITY_ACCESS in project.yml.
import Foundation

/// Live state of a Security Access (UDS 0x27) unlock attempt, shown on the Security Access screen.
struct SecurityState: Equatable {
    var running = false
    /// A short human status while running ("Requesting seed…"), or nil.
    var step: String? = nil
    var ecuCode: String? = nil
    var level = 1
    var outcome: SecurityOutcome? = nil
}

/// How a Security Access attempt ended.
enum SecurityOutcome: Equatable {
    /// The module accepted the key: SecurityAccess is unlocked.
    case unlocked
    /// The module returned an all-zero seed: it is already unlocked.
    case alreadyUnlocked
    /// The module rejected the request or key (NRC, e.g. 0x35 invalid key, 0x36 too many attempts).
    case refused(nrc: Int)
    /// The signing service refused or errored (HTTP code + message, e.g. 403 VIN not permitted).
    case serverError(code: Int, message: String)
    /// No seed could be read from the module's reply.
    case noSeed
    /// The module didn't answer.
    case noAnswer
    /// The module stayed silent at a specific step; detail carries the raw adapter reply for diagnosis.
    case moduleSilent(step: String, detail: String)
    /// The signing service couldn't be reached.
    case network
    /// The car wasn't in a safe state (not parked, charging, driving, stale readings).
    case blocked(reason: String)
}

/// Talks to the access-controlled signing service at `base`. The service holds the per-ECU private
/// keys; the app sends a seed + VIN + its account token and gets back the SecurityAccess key. Keys
/// are never stored in the app. See worker/ (sign.oceanlive.org) and legal/security-access-eula.md.
enum SeedKeySigner {
    static let base = "https://sign.oceanlive.org"

    enum Result {
        case ok(keyHex: String)
        case error(code: Int, message: String)
        case network
    }

    /// The key in capitals when it is exactly 64 bytes of hex, or nil. It goes into a command for the adapter, so
    /// nothing else from the service may get there.
    static func validKey(_ key: String) -> String? {
        let upper = key.uppercased()
        guard upper.utf8.count == 128, upper.utf8.allSatisfy({ (0x30...0x39).contains($0) || (0x41...0x46).contains($0) }) else { return nil }
        return upper
    }

    static func sign(ecu: String, level: Int, seedHex: String, vin: String, token: String) async -> Result {
        guard let url = URL(string: base + "/sign") else { return .network }
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(
            withJSONObject: ["ecu": ecu, "level": level, "seed": seedHex, "vin": vin])
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            if (200...299).contains(code), let key = json?["key"] as? String {
                guard let valid = validKey(key) else {
                    return .error(code: code, message: String(localized: "The service sent a key that isn't valid. Nothing was sent to the car."))
                }
                return .ok(keyHex: valid)
            }
            let message = (json?["error"] as? String) ?? "HTTP \(code)"
            return .error(code: code, message: message)
        } catch {
            return .network
        }
    }
}
#endif
