#if SECURITY_ACCESS // Off in every build: see SECURITY_ACCESS in project.yml.
import SwiftUI

/// Security Access page (UDS 0x27). Presented as a sheet from Settings. Separate from the rest of the
/// app. Gated behind a EULA that everyone must accept except the owner. Reads a seed from a module, has
/// the access-controlled signing service sign it, and sends the key back to unlock SecurityAccess.
struct SecurityAccessView: View {
    @EnvironmentObject var car: Car
    @StateObject private var accounts = Accounts.shared
    @Environment(\.dismiss) private var dismiss

    @State private var token = ""
    /// The token as it is in the Keychain, or nil until that has been read.
    @State private var storedToken: String?
    @State private var selected = "ICC"
    @State private var level = 1
    @State private var confirm = false
    @FocusState private var tokenFocused: Bool

    private var isOwner: Bool {
        (accounts.account?.email?.lowercased()) == BusinessLog.ownerEmail.lowercased()
    }

    var body: some View {
        Page(title: String(localized: "Security Access"), band: true) {
            Text("Advanced. Unlocks UDS SecurityAccess (service 0x27) on a module. Use only on a car you own or are authorized to service.")
                .font(.ds(size: 13)).foregroundStyle(Theme.dim)
                .fixedSize(horizontal: false, vertical: true)

            if !isOwner && !car.settings.eulaAccepted(version: Self.eulaVersion, account: accounts.account?.id) {
                eula
            } else {
                tool
            }
        }
        .onAppear {
            guard storedToken == nil, let saved = SecretStore.get(SecretStore.securityTokenAccount) else { return }
            storedToken = saved
            token = saved
        }
        .onDisappear(perform: saveToken)
    }

    /// Saves the token once it is typed in, not for every character.
    private func saveToken() {
        guard token != storedToken ?? "", SecretStore.set(token, for: SecretStore.securityTokenAccount) else { return }
        storedToken = token
    }

    // MARK: EULA gate

    private var eula: some View {
        VStack(spacing: 12) {
            SectionTitle(String(localized: "Before you continue"))
            CardBox {
                ScrollView {
                    Text(Self.eulaText).font(.ds(size: 13)).foregroundStyle(Theme.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxHeight: 360)
            }
            GradientButton(title: String(localized: "I Agree")) {
                car.updateSettings {
                    $0.eulaVersion = Self.eulaVersion
                    $0.eulaAccount = accounts.account?.id ?? ""
                }
            }
            GhostButton(title: String(localized: "Decline")) { dismiss() }
        }
    }

    // MARK: Tool

    private var tool: some View {
        VStack(spacing: 0) {
            SectionTitle(String(localized: "Signing token"))
            CardBox {
                SecureField("Account token", text: $token)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .foregroundStyle(Theme.text)
                    .padding(12)
                    .background(Theme.bg, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.edge, lineWidth: 1))
                    .focused($tokenFocused)
                    .onSubmit(saveToken)
                    .onChange(of: tokenFocused) { _, focused in if !focused { saveToken() } }
                Text("The token your operator issued you. It is tied to your VIN; the service refuses other cars.")
                    .font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 6)
                    .fixedSize(horizontal: false, vertical: true)
            }

            SectionTitle(String(localized: "Vehicle"))
            CardBox {
                if let vin = car.state.vin {
                    Text(verbatim: "VIN: \(vin)").font(.ds(size: 14)).foregroundStyle(Theme.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text("VIN not read yet — connect to the car first.")
                        .font(.ds(size: 14)).foregroundStyle(Theme.warn)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            SectionTitle(String(localized: "Module"))
            CardBox {
                Picker("Module", selection: $selected) {
                    ForEach(Ecus.scanList.filter(\.canUnlock)) { ecu in
                        Text(verbatim: "\(ecu.code) · \(ecu.name)").tag(ecu.code)
                    }
                }
                .pickerStyle(.menu)
                .tint(Theme.aqua)
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            SectionTitle(String(localized: "Level"))
            CardBox {
                Picker("Level", selection: $level) {
                    Text(verbatim: "1 · App").tag(1)
                    Text(verbatim: "2 · Coding").tag(2)
                    Text(verbatim: "3 · FBL").tag(3)
                }
                .pickerStyle(.segmented)
            }

            SectionTitle(String(localized: "Unlock"))
            CardBox {
                Text("The car must be in Park, unplugged, with the climate off. SecurityAccess unlocks privileged diagnostics — only you are responsible for what follows.")
                    .font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.bottom, 8)
                    .fixedSize(horizontal: false, vertical: true)
                Text("Unlock sends the car's VIN, the module, the level and the module's seed with your token to the signing service (sign.oceanlive.org), which logs each request.")
                    .font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.bottom, 8)
                    .fixedSize(horizontal: false, vertical: true)
                if let reason = car.changeBlockedReason {
                    Text(reason).font(.ds(size: 12)).foregroundStyle(Theme.warn).padding(.bottom, 8)
                        .fixedSize(horizontal: false, vertical: true)
                }
                GradientButton(
                    title: car.security.running ? (car.security.step ?? String(localized: "Working…")) : String(localized: "Unlock \(selected) (level \(level))"),
                    enabled: canRun,
                ) { confirm = true }

                if let outcome = car.security.outcome {
                    let r = Self.outcomeText(outcome)
                    Text(r.text).font(.ds(size: 14)).foregroundStyle(r.color).padding(.top, 10)
                        .fixedSize(horizontal: false, vertical: true)
                    GhostButton(title: String(localized: "Dismiss")) { car.dismissSecurity() }
                }
            }

            GhostButton(title: String(localized: "Close")) { dismiss() }.padding(.top, 8)
        }
        .alert(String(localized: "Unlock SecurityAccess?"), isPresented: $confirm) {
            Button(String(localized: "Unlock"), role: .destructive) {
                saveToken()
                car.unlockSecurity(ecu: Ecus.byCode(selected), level: level)
            }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text("This unlocks privileged diagnostic access on \(selected) at level \(level). Only on a car you own or are authorized to service, parked and unplugged.")
        }
    }

    private var canRun: Bool {
        car.state.connected && !token.isEmpty && car.state.vin != nil
            && car.changeBlockedReason == nil && !car.security.running
    }

    private static func outcomeText(_ o: SecurityOutcome) -> (text: String, color: Color) {
        switch o {
        case .unlocked: return (String(localized: "Unlocked. The module accepted the key."), Theme.good)
        case .alreadyUnlocked: return (String(localized: "Already unlocked (the module returned a zero seed)."), Theme.good)
        case .refused(let nrc): return (String(localized: "The module refused it — \(nrcText(nrc)) (NRC 0x\(String(format: "%02X", nrc)))."), Theme.bad)
        case .serverError(let code, let message):
            return (code == 0 ? message : String(localized: "Signing service: \(message) (HTTP \(code))."), Theme.bad)
        case .noSeed: return (String(localized: "No seed in the module's reply."), Theme.bad)
        case .noAnswer: return (String(localized: "The module didn't answer."), Theme.bad)
        case .moduleSilent(let step, let detail):
            return (String(localized: "No answer to the \(step). \(detail)"), Theme.bad)
        case .network: return (String(localized: "Couldn't reach the signing service."), Theme.bad)
        case .blocked(let reason): return (reason, Theme.warn)
        }
    }

    private static func nrcText(_ nrc: Int) -> String {
        switch nrc {
        case 0x33: return String(localized: "security access denied")
        case 0x35: return String(localized: "invalid key")
        case 0x36: return String(localized: "too many attempts")
        case 0x37: return String(localized: "required time delay not expired")
        default: return String(localized: "rejected")
        }
    }

    /// The date of the agreement below (legal/security-access-eula.md). Change it with the text, so everyone is asked again.
    private static let eulaVersion = "2026-12-17"

    private static let eulaText = """
    Ocean Live — Security Access Add-On. End User License Agreement and Assumption of Risk.

    This feature performs UDS SecurityAccess (service 0x27) on vehicle modules, unlocking privileged \
    diagnostic access. The rest of Ocean Live only reads and clears codes or restarts modules.

    1. You may use this ONLY on a vehicle you own, or are explicitly and lawfully authorized to service, \
    and only for the VIN(s) assigned to your account.

    2. Use it only with the car parked, in Park, unplugged, climate off, and in a safe location. You are \
    solely responsible for the vehicle's condition and for anyone's safety.

    3. Unlocking or modifying modules can damage the vehicle, affect safety systems, void warranties, and \
    may be regulated where you live. You assume ALL risk and are responsible for compliance with the law.

    4. The feature and signing service are provided "AS IS", without warranty of any kind. To the maximum \
    extent permitted by law, the author is not liable for any damages, injury, or loss arising from your use.

    5. You agree to indemnify and hold the author harmless from any claims arising from your use or any \
    violation of this agreement or the law.

    6. Access is granted per-account and per-VIN and may be limited or revoked at any time. Every request \
    is logged. Sharing or extracting keys terminates your access and may be unlawful.

    7. Ocean Live is independent, owner-made software, not affiliated with or endorsed by the vehicle \
    manufacturer.

    By tapping I Agree you accept this agreement. If you do not agree, do not use this feature; the rest \
    of the app works without it.
    """
}
#endif
