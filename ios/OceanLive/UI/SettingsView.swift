import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var car: Car
    @StateObject private var accounts = Accounts.shared
    @StateObject private var businessLog = BusinessLogStore.shared
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @State private var customKwh = ""
    @State private var homePrice = ""
    @State private var dcPrice = ""
    #if SECURITY_ACCESS
    @State private var showSecurity = false
    #endif
    @State private var confirmClear = false
    /// iPhone has notifications off for Ocean Live, so the alerts below can't show.
    @State private var alertsBlocked = false

    var body: some View {
        Page(title: String(localized: "Settings"), band: true) {
            let s = car.settings

            if Accounts.required { AccountSection() }

            SupportSection()

            SectionTitle(String(localized: "Car"))
            CardBox {
                VStack(spacing: 8) {
                    ForEach(CarModel.allCases) { m in
                        let selected = s.model == m
                        Button { car.updateSettings { $0.model = m } } label: {
                            Text(m.label + (m.usableKwh > 0 ? " · \(Format.n(m.usableKwh, 1)) kWh" : ""))
                                .font(.ds(size: 15, weight: selected ? .semibold : .regular))
                                .foregroundStyle(selected ? Theme.aqua : Theme.text)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(12)
                                .background(selected ? Theme.aqua.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 12))
                                .overlay(RoundedRectangle(cornerRadius: 12).stroke(selected ? Theme.aqua.opacity(0.6) : Theme.edge, lineWidth: 1))
                        }
                        .buttonStyle(PressStyle())
                    }
                }
                if s.model == .custom {
                    Field(label: "Usable battery in kWh", text: $customKwh, keyboard: .decimalPad)
                        .onAppear { customKwh = Format.n(s.customKwh, 1) }
                        .onChange(of: customKwh) { _, v in
                            if let d = Double(v.replacingOccurrences(of: ",", with: ".")), (20...200).contains(d) {
                                car.updateSettings { $0.customKwh = d }
                            }
                        }
                        .padding(.top, 8)
                }
                Note(String(localized: "Published usable capacity: 106.5 kWh for One, Extreme and Ultra, about 75 kWh for the Sport. Used for range and charge-time estimates."))
            }

            SectionTitle(String(localized: "Charging cost"))
            CardBox {
                Field(label: "Currency symbol", text: binding(\.currency))
                Field(label: "Home price per kWh", text: $homePrice, keyboard: .decimalPad)
                    .onAppear { homePrice = s.homePrice > 0 ? String(s.homePrice) : "" }
                    .onChange(of: homePrice) { _, v in
                        if let d = Self.price(v) { car.updateSettings { $0.homePrice = d } }
                    }
                Field(label: "DC fast price per kWh", text: $dcPrice, keyboard: .decimalPad)
                    .onAppear { dcPrice = s.dcPrice > 0 ? String(s.dcPrice) : "" }
                    .onChange(of: dcPrice) { _, v in
                        if let d = Self.price(v) { car.updateSettings { $0.dcPrice = d } }
                    }
                Note(String(localized: "Shows what each charge cost in Trips, using these prices. Leave a price empty to hide costs for that kind of charge."))
            }

            SectionTitle(String(localized: "Units and screen"))
            CardBox {
                ToggleRow(label: "Use miles", value: s.useMiles) { v in car.updateSettings { $0.useMiles = v } }
                ToggleRow(label: "Use Fahrenheit", value: s.useFahrenheit) { v in car.updateSettings { $0.useFahrenheit = v } }
                ToggleRow(label: "Keep the screen on while connected", value: s.keepScreenOn) { v in car.updateSettings { $0.keepScreenOn = v } }
            }

            SectionTitle(String(localized: "Adapter"))
            CardBox {
                ToggleRow(label: "Connect automatically when the app opens", value: s.autoStart) { v in car.updateSettings { $0.autoStart = v } }
                Note(s.adapterName.map { String(localized: "Saved adapter: \($0)") } ?? String(localized: "No saved adapter yet."))
                if s.adapterId != nil {
                    Button("Forget saved adapter") { car.forgetAdapter() }.foregroundStyle(Theme.bad).padding(.top, 8)
                }
            }

            SectionTitle(String(localized: "12V battery"))
            CardBox {
                ToggleRow(label: "Watch 12V while the car sleeps", value: s.v12Watch) { v in
                    // The low-12V warning while the car sleeps needs notifications.
                    if v && s.healthAlerts { Alerts.requestPermission() }
                    car.updateSettings { $0.v12Watch = v }
                }
                Note(V12Watch.settingNote)
                Note(V12Watch.iPhoneNote)
                if s.v12Watch {
                    Text("Check every").font(.ds(size: 15)).foregroundStyle(Theme.text).padding(.top, 12)
                    HStack(spacing: 8) {
                        ForEach(V12Watch.intervals, id: \.self) { m in
                            let selected = s.v12WatchMinutes == m
                            Button { car.updateSettings { $0.v12WatchMinutes = m } } label: {
                                Text(verbatim: "\(m) min")
                                    .font(.ds(size: 14, weight: selected ? .semibold : .regular))
                                    .foregroundStyle(selected ? Theme.aqua : Theme.text)
                                    .frame(maxWidth: .infinity, minHeight: 36)
                                    .background(selected ? Theme.aqua.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 12))
                                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(selected ? Theme.aqua.opacity(0.6) : Theme.edge, lineWidth: 1))
                            }
                            .buttonStyle(PressStyle())
                        }
                    }
                    .padding(.top, 6)
                    .animation(.snappy, value: s.v12WatchMinutes)
                    Note(String(localized: "Shorter means more readings, but the adapter stays busier."))
                    Note(String(localized: "With Battery warnings on, you get a notification when the 12V drops below 12.2 V while the car sleeps, and again below 11.8 V."))
                    ToggleRow(label: "Keep the adapter connected", value: s.v12WatchKeepConnected) { v in
                        car.updateSettings { $0.v12WatchKeepConnected = v }
                    }
                    .padding(.top, 8)
                    Note(V12Watch.keepConnectedNote)
                }
            }

            SectionTitle(String(localized: "Alerts"))
            CardBox {
                ToggleRow(label: "Charge alerts", value: s.alertsOn) { v in
                    if v { Alerts.requestPermission() }
                    car.updateSettings { $0.alertsOn = v }
                }
                if s.alertsOn {
                    SliderRow(label: "Notify when charging reaches", value: s.alertHigh, range: 50...100) { v in car.updateSettings { $0.alertHigh = v } }
                    SliderRow(label: "Notify when charge drops to", value: s.alertLow, range: 5...50) { v in car.updateSettings { $0.alertLow = v } }
                    ToggleRow(label: "Notify when charging stops", value: s.alertStop) { v in car.updateSettings { $0.alertStop = v } }
                }
                ToggleRow(label: "Battery warnings (12V low, uneven cells, hot pack)", value: s.healthAlerts) { v in
                    if v { Alerts.requestPermission() }
                    car.updateSettings { $0.healthAlerts = v }
                }
                if alertsBlocked && (s.alertsOn || s.healthAlerts) {
                    Text("Notifications are off for Ocean Live in iPhone's Settings, so these alerts can't show.")
                        .font(.ds(size: 12)).foregroundStyle(Theme.warn).padding(.top, 6)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("Turn on notifications") {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                    }
                    .foregroundStyle(Theme.aqua).frame(minHeight: 44)
                }
                Note(String(localized: "Alerts work while the app is open or connected in the background. iPhone may pause the connection when the app has been in the background for a long time."))
            }

            SectionTitle(String(localized: "ABRP"))
            CardBox {
                Field(label: "ABRP generic token", text: binding(\.abrpToken), secret: true)
                Field(label: "Telemetry API key", text: binding(\.abrpKey), secret: true)
                if s.abrpToken.isEmpty != s.abrpKey.isEmpty {
                    Text("Both the token and the API key are needed to send to ABRP.").font(.ds(size: 12)).foregroundStyle(Theme.warn)
                }
                SliderRow(label: "Send every", value: s.abrpEverySec, range: 5...60, suffix: " sec") { v in car.updateSettings { $0.abrpEverySec = v } }
                ToggleRow(label: "Include phone location", value: s.abrpLocation) { v in car.updateSettings { $0.abrpLocation = v } }
                Note(String(localized: "Leave both empty to send nothing to ABRP. In ABRP open your car, choose Live data, then Generic to get the token. The API key is a free telemetry key from abetterrouteplanner.com/resources/api."))
                Note(Self.internetUse)
            }

            SectionTitle(String(localized: "Advanced"))
            CardBox {
                ToggleRow(label: "Flip current sign", value: s.flipCurrent) { v in car.updateSettings { $0.flipCurrent = v } }
                Note(String(localized: "Turn on only if charging shows as using power on your car."))
            }

            SectionTitle(String(localized: "Saved car data"))
            CardBox {
                Note(String(localized: "Your drives, charges, fault scans, 12V log and parked drain are saved on this phone."))
                GhostButton(title: String(localized: "Clear all car data"), color: Theme.bad) { confirmClear = true }
                    .padding(.top, 10)
            }

            #if SECURITY_ACCESS
            SectionTitle(String(localized: "Security access"))
            CardBox {
                Button { showSecurity = true } label: {
                    HStack {
                        Text("Open Security Access").font(.ds(size: 15)).foregroundStyle(Theme.text)
                        Spacer()
                        Image(systemName: "chevron.right").foregroundStyle(Theme.dim)
                    }
                }
                .buttonStyle(PressStyle())
                Note(String(localized: "Advanced: unlock UDS SecurityAccess (0x27) on a module. Owner or authorized use only."))
            }
            #endif

            // The owner's business use log: TestFlight and debug builds only, and only for the owner.
            if BusinessLog.available(isTestFlight: BusinessLog.isTestFlight, isDebug: BusinessLog.isDebug,
                                     email: accounts.account?.email, unlocked: businessLog.unlocked) {
                BusinessLogSection()
            }

            let footer = Text(Self.about)
                .font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 18)
            if BusinessLog.buildAllows {
                // Holding the version text for two seconds turns the business use log on or off, for when the
                // owner is signed in with another address. App Store builds get the plain text, with no gesture.
                // The empty tap comes first so a drag that starts on the text still scrolls the page.
                footer
                    .contentShape(Rectangle())
                    .onTapGesture {}
                    .onLongPressGesture(minimumDuration: 2) { businessLog.setUnlocked(!businessLog.unlocked) }
                    .sensoryFeedback(.success, trigger: businessLog.unlocked)
            } else {
                footer
            }
        }
        #if SECURITY_ACCESS
        .sheet(isPresented: $showSecurity) { SecurityAccessView().environmentObject(car) }
        #endif
        .alert("Clear all car data?", isPresented: $confirmClear) {
            Button("Clear", role: .destructive) { car.clearCarData() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This deletes every saved drive, charge and fault scan, the 12V log and the parked drain, including the data used to measure battery capacity. It can't be undone.")
        }
        // Again after a visit to iPhone's Settings or the permission question.
        .task(id: scenePhase) { alertsBlocked = await Alerts.blocked() }
    }

    private static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""

    /// What the app uses the internet for, besides ABRP.
    private static var internetUse: String {
        #if SECURITY_ACCESS
        return String(localized: "Apart from ABRP, Ocean Live uses the internet for your account and balance, Any questions? (questions and reports about answers), planning and sending trips (the places, and your location for My location), Driftwood (pairing this phone, the car's status and your commands), Security Access (the car's VIN and the module's seed) and tips, which go through the App Store. The privacy policy has the details.")
        #else
        return String(localized: "Apart from ABRP, Ocean Live uses the internet for your account and balance, Any questions? (questions and reports about answers), planning and sending trips (the places, and your location for My location), Driftwood (pairing this phone, the car's status and your commands) and tips, which go through the App Store. The privacy policy has the details.")
        #endif
    }

    /// The line at the bottom, with the version.
    private static var about: String {
        #if SECURITY_ACCESS
        return String(localized: "Ocean Live \(Self.version) · unofficial community app. It mostly reads from the car, except when you clear fault codes or restart a module from the Faults tab, or use the Security Access add-on.")
        #else
        return String(localized: "Ocean Live \(Self.version) · unofficial community app. It mostly reads from the car, except when you clear fault codes or restart a module from the Faults tab.")
        #endif
    }

    /// A typed price, or nil while it isn't a valid number. Empty means not set.
    static func price(_ text: String) -> Double? {
        let t = text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        if t.isEmpty { return 0 }
        guard let d = Double(t), (0...100).contains(d) else { return nil }
        return d
    }

    private func binding(_ key: WritableKeyPath<Settings, String>) -> Binding<String> {
        Binding(get: { car.settings[keyPath: key] }, set: { v in car.updateSettings { $0[keyPath: key] = v } })
    }
}

private struct Note: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text).font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 6)
            .fixedSize(horizontal: false, vertical: true)
    }
}

private struct ToggleRow: View {
    let label: LocalizedStringKey
    let value: Bool
    let onChange: (Bool) -> Void

    var body: some View {
        Toggle(isOn: Binding(get: { value }, set: { onChange($0) })) {
            Text(label).font(.ds(size: 15)).foregroundStyle(Theme.text)
        }
        .tint(Theme.aqua)
        .padding(.vertical, 6)
    }
}

private struct SliderRow: View {
    let label: LocalizedStringKey
    let value: Int
    let range: ClosedRange<Int>
    var suffix = "%"
    let onChange: (Int) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(label).font(.ds(size: 15)).foregroundStyle(Theme.text)
                Spacer()
                RollingText(text: "\(value)\(suffix)", color: Theme.aqua, size: 15)
            }
            Slider(value: Binding(get: { Double(value) }, set: { onChange(Int($0.rounded())) }),
                   in: Double(range.lowerBound)...Double(range.upperBound), step: 1)
                .tint(Theme.aqua)
        }
        .padding(.vertical, 4)
    }
}

private struct Field: View {
    let label: LocalizedStringKey
    @Binding var text: String
    var keyboard: UIKeyboardType = .default
    var secret = false
    @FocusState private var focused: Bool

    /// Decimal and number pads have no return key, so these fields get their own Done button.
    private var needsDone: Bool {
        keyboard == .decimalPad || keyboard == .numberPad || keyboard == .phonePad
    }

    var body: some View {
        HStack(spacing: 8) {
            Group {
                if secret {
                    SecureField(label, text: $text)
                } else {
                    TextField(label, text: $text).keyboardType(keyboard)
                }
            }
            .focused($focused)
            .submitLabel(.done)
            .onSubmit { focused = false }
            if needsDone && focused {
                Button(String(localized: "Done")) { focused = false }
                    .font(.ds(size: 15, weight: .semibold))
                    .foregroundStyle(Theme.aqua)
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityLabel(Text("Done"))
            }
        }
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .foregroundStyle(Theme.text)
        .padding(12)
        .background(Theme.bg, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.edge, lineWidth: 1))
        .padding(.vertical, 4)
    }
}
