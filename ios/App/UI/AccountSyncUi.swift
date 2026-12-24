import Security
import SwiftUI
import WaylineCore

// Signing in on iOS to sync saved lists. Mirrors android/app/.../ui/AccountSyncUi.kt.

/// How the lists keep in step with an account on this phone.
enum ListSyncMode { case off, server, `private` }

/// Keeps this phone's sign-in and the account's sync key in the Keychain, readable only on this device after it
/// is first unlocked. The sync state (where the last sync got to) sits beside the lists.
final class DeviceAccountStore {
    private struct Secrets: Codable {
        var signIn: DeviceSignIn
        var syncKey: String?
    }

    private let service = "io.github.bishop-v.wayline.account"
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "device"]
    }

    private func read() -> Secrets? {
        var item: CFTypeRef?
        var search = query
        search[kSecReturnData as String] = true
        search[kSecMatchLimit as String] = kSecMatchLimitOne
        guard SecItemCopyMatching(search as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Secrets.self, from: data)
    }

    private func write(_ secrets: Secrets?) {
        SecItemDelete(query as CFDictionary)
        guard let secrets, let data = try? JSONEncoder().encode(secrets) else { return }
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    func signIn() -> DeviceSignIn? { read()?.signIn }
    func saveSignIn(_ signIn: DeviceSignIn) { write(Secrets(signIn: signIn, syncKey: nil)) }
    func syncKey() -> String? { read()?.syncKey }

    func saveSyncKey(_ key: String?) {
        guard var secrets = read() else { return }
        secrets.syncKey = key
        write(secrets)
    }

    func syncState(accountId: Int64) -> ListSyncState? {
        defaults.data(forKey: "wayline_sync_state_\(accountId)").flatMap { try? JSONDecoder().decode(ListSyncState.self, from: $0) }
    }

    func saveSyncState(accountId: Int64, _ state: ListSyncState) {
        defaults.set(try? JSONEncoder().encode(state), forKey: "wayline_sync_state_\(accountId)")
    }

    /// Forgets the sign-in, the key and where sync got to. The lists stay on the phone.
    func forget(accountId: Int64?) {
        write(nil)
        if let accountId { defaults.removeObject(forKey: "wayline_sync_state_\(accountId)") }
    }
}

/// What syncing means for the lists, in the web app's words.
func syncNote(_ mode: ListSyncMode) -> String {
    switch mode {
    case .server:
        return "Your saved lists sync to your other signed-in devices through this server. Whoever runs this Wayline server could read your synced lists."
    case .private:
        return "Private sync is on for your account, so your lists don't sync on this phone yet. They stay on this phone."
    case .off:
        return "Your lists aren't syncing right now. They stay on this phone."
    }
}

/// The account part of Account and settings: sign in to sync saved lists, or who's signed in and what that means.
struct AccountSyncSection: View {
    let signedIn: DeviceSignIn?
    let mode: ListSyncMode
    let busy: Bool
    let error: String?
    let onSignIn: (String, String) -> Void
    let onSignOut: () -> Void

    @State private var signingIn = false
    @State private var username = ""
    @State private var password = ""

    var body: some View {
        Section("Wayline account") {
            if let signedIn {
                Text("Signed in" + (signedIn.username.map { " as \($0)" } ?? ""))
                Text(syncNote(mode)).font(.footnote).foregroundStyle(WaylineColors.onSurfaceVariant)
                Button("Sign out", action: onSignOut).disabled(busy)
            } else {
                Text("Your saved lists stay on this phone. Sign in to keep them in step with your other devices.")
                Button("Sign in") { username = ""; password = ""; signingIn = true }.disabled(busy)
            }
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
        }
        .alert("Sign in", isPresented: $signingIn) {
            TextField("Username", text: $username).textContentType(.username).textInputAutocapitalization(.never)
            SecureField("Password", text: $password).textContentType(.password)
            Button("Sign in") { onSignIn(username.trimmingCharacters(in: .whitespaces), password) }
            Button("Cancel", role: .cancel) {}
        }
    }
}
