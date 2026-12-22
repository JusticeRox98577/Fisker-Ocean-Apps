import SwiftUI
import UserNotifications

@main
struct OceanLiveApp: App {
    @StateObject private var car = Car.shared

    init() {
        // Must be registered before launch finishes. Only ever asks the adapter for the 12V.
        V12Background.register()
        // Without this, iPhone shows no notification while the app is open. Also must be set before launch finishes.
        UNUserNotificationCenter.current().delegate = ForegroundNotifications.shared
        // Finishes tips the App Store hands over outside the Support screen (Ask to Buy, interrupted purchases).
        MainActor.assumeIsolated { Tips.shared.start() }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(car)
                // Driftwood body text everywhere a view doesn't set its own font (toggles, fields, labels).
                .font(.custom(BrandFont.nunito, size: 17, relativeTo: .body))
        }
    }
}

struct RootView: View {
    @EnvironmentObject var car: Car
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var accounts = Accounts.shared
    @State private var tab = 0
    /// The app opens on a choice: the OBD dashboard, or Nova (StartView). Home returns to it.
    @State private var section: String?

    init() {
        // Driftwood tab bar: white (night: card) with a Sand hairline, Deep sea for the selected tab,
        // Muted ink for the others, labels in Nunito Sans Bold.
        let bar = UITabBarAppearance()
        bar.configureWithOpaqueBackground()
        bar.backgroundColor = Theme.uiCard
        bar.shadowColor = Theme.uiEdge
        let label = UIFont(name: BrandFont.nunitoBold, size: 12) ?? .systemFont(ofSize: 12, weight: .bold)
        for item in [bar.stackedLayoutAppearance, bar.inlineLayoutAppearance, bar.compactInlineLayoutAppearance] {
            item.normal.iconColor = Theme.uiDim
            item.normal.titleTextAttributes = [.foregroundColor: Theme.uiDim, .font: label]
            item.selected.iconColor = Theme.uiAqua
            item.selected.titleTextAttributes = [.foregroundColor: Theme.uiAqua, .font: label]
        }
        UITabBar.appearance().standardAppearance = bar
        UITabBar.appearance().scrollEdgeAppearance = bar
    }

    var body: some View {
        Group {
            // An Ocean Live account is needed once (builds with the server address, same as Android);
            // after that the app works offline. The car side below runs the same either way.
            if Accounts.required && !accounts.signedIn {
                SignInView()
            } else if section == nil {
                StartView(onObd: { section = "obd" }, onNova: { section = "nova" })
            } else if section == "nova" {
                NovaView(onBack: { section = nil })
            } else {
                TabView(selection: $tab) {
                    LiveView().tabItem { Label("Live", systemImage: "bolt.circle") }.tag(0)
                    BatteryView().tabItem { Label("Battery", systemImage: "battery.75percent") }.tag(1)
                    TripsView().tabItem { Label("Trips", systemImage: "point.topleft.down.to.point.bottomright.curvepath") }.tag(2)
                    FaultsView().tabItem { Label("Faults", systemImage: "exclamationmark.triangle") }.tag(3)
                    SettingsView().tabItem { Label("Settings", systemImage: "gearshape") }.tag(4)
                }
                .tint(Theme.cyan)
                .safeAreaInset(edge: .top, spacing: 0) {
                    HStack {
                        Button { section = nil } label: {
                            Label("Home", systemImage: "chevron.left").font(.ds(size: 15, weight: .bold))
                        }
                        .foregroundStyle(Theme.aqua)
                        .frame(minHeight: 36)
                        Spacer()
                    }
                    .padding(.horizontal, 16)
                    .background(Theme.bg)
                }
            }
        }
        // Connects only once the app is actually on screen, never from a launch in the background.
        .task { car.setInBackground(scenePhase != .active) }
        // The App Store pre-order credit: at launch and after each sign-in. Only StoreKit and the Ocean Live
        // server; never the car. Does nothing without a pre-order or once the server has settled it.
        .task(id: accounts.token) { await Rewards.shared.claimIfDue() }
        .onChange(of: scenePhase) { _, phase in
            // Off screen, a parked car is left to sleep after a while; back on screen connects again.
            car.setInBackground(phase != .active)
            // On screen means unlocked: read the saved session if the Keychain was locked at launch.
            if phase == .active { accounts.retryKeychain() }
            // Remember the last reading in case iPhone ends the app while it's in the background.
            if phase == .background {
                car.saveProgress()
                car.leaveScan()
            }
        }
    }
}
