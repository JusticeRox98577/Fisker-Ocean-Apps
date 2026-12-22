import Foundation
import Security

/// The ABRP token and API key, and the Ocean Live session token, kept in this iPhone's Keychain instead of with the other settings. Readable
/// only after the first unlock since the iPhone started, never in backups or on another device, and in the
/// app's own Keychain group, so the widgets and the watch (which share the App Group) can't read them.
enum SecretStore {
    private static let service = "com.justice.OceanABRP.abrp"
    static let tokenAccount = "abrpToken"
    static let keyAccount = "abrpKey"
    /// The Ocean Live account's session token (see Accounts).
    static let sessionAccount = "oceanLiveSession"
    /// The Security Access signing-service account token (see SecurityAccess / SecurityAccessView).
    static let securityTokenAccount = "securityToken"
    /// The key this phone signs Driftwood commands with (see NovaPhone).
    static let novaKeyAccount = "novaPhoneKey"

    private static var leftovers = SecretLeftovers()

    /// Removes what an earlier install of the app left in the Keychain (see SecretLeftovers). Returns false while the
    /// Keychain can't be read or changed yet: nothing in it may be used until this has worked.
    static func clearLeftovers() -> Bool { leftovers.clear() }

    /// The saved value, "" when there is none, or nil when the Keychain can't be read right now
    /// (for example before the first unlock).
    static func get(_ account: String) -> String? {
        read(account).value
    }

    /// Like `get`, with the Keychain's status, so a caller can tell "locked until the first unlock"
    /// (errSecInteractionNotAllowed) from a failure that won't go away by waiting.
    static func read(_ account: String) -> (value: String?, status: OSStatus) {
        var query = base(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return ("", status) }
        guard status == errSecSuccess, let data = item as? Data else { return (nil, status) }
        return (String(data: data, encoding: .utf8) ?? "", status)
    }

    /// Saves the value, or removes it when empty. Returns whether that worked.
    @discardableResult
    static func set(_ value: String, for account: String) -> Bool {
        if value.isEmpty {
            let status = SecItemDelete(base(account) as CFDictionary)
            return status == errSecSuccess || status == errSecItemNotFound
        }
        let attributes: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = SecItemUpdate(base(account) as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var add = base(account)
            add.merge(attributes) { $1 }
            status = SecItemAdd(add as CFDictionary, nil)
        }
        return status == errSecSuccess
    }

    private static func base(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }
}

/// iOS keeps Keychain items when the app is deleted. The first launch of an install removes the ones left from
/// before, so nothing is shared or unlocked with them unasked. Settings or a pairing already here mean this is an
/// update, and they stay. Accounts does the same for its session.
struct SecretLeftovers {
    private static let installKey = "secrets_install"
    private static let usedKeys = ["settings", "adapter_id", "nova.uid", "nova.pendingCode"]
    private static let accounts = [SecretStore.tokenAccount, SecretStore.keyAccount, SecretStore.securityTokenAccount,
                                   SecretStore.novaKeyAccount]

    private let defaults: UserDefaults
    /// The value, "" when there is none, or nil while the Keychain is locked.
    private let read: (String) -> String?
    private let delete: (String) -> Bool
    /// This run of the app started before the first unlock since the iPhone started.
    private var startedLocked = false

    init(defaults: UserDefaults = .standard, read: @escaping (String) -> String? = { SecretStore.get($0) },
         delete: @escaping (String) -> Bool = { SecretStore.set("", for: $0) }) {
        self.defaults = defaults
        self.read = read
        self.delete = delete
    }

    mutating func clear() -> Bool {
        if defaults.string(forKey: Self.installKey) == "done" { return true }
        // Before the first unlock the settings read as empty too, just like on a new install: decide nothing then.
        guard Self.accounts.allSatisfy({ read($0) != nil }) else {
            startedLocked = true
            return false
        }
        // Only an app that has run before is started that early, so nothing here is a leftover. The settings may
        // keep reading as empty until the app is started again: that launch notes what kind of install this is.
        if startedLocked { return true }
        if defaults.string(forKey: Self.installKey) == nil, Self.usedKeys.contains(where: { defaults.object(forKey: $0) != nil }) {
            defaults.set("done", forKey: Self.installKey)
            return true
        }
        // Noted first, so settings saved before this works don't make the next launch look like an update.
        defaults.set("clear", forKey: Self.installKey)
        let cleared = Self.accounts.map { delete($0) }
        guard cleared.allSatisfy({ $0 }) else { return false }
        defaults.set("done", forKey: Self.installKey)
        return true
    }
}
