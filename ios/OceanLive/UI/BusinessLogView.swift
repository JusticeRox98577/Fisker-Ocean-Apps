import SwiftUI
import UniformTypeIdentifiers

// Owner-only and English-only: every text here is `Text(verbatim:)` or a plain `String`, never a
// `LocalizedStringKey` literal or `String(localized:)`, so none of it enters Localizable.xcstrings.

/// The Settings entry that opens the business use log. Only shown when `BusinessLog.available` says so.
struct BusinessLogSection: View {
    @EnvironmentObject var car: Car
    @StateObject private var store = BusinessLogStore.shared
    @State private var showLog = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionTitle("Owner tools")
            Button {
                store.loadIfNeeded()
                showLog = true
            } label: {
                CardBox {
                    HStack(spacing: 12) {
                        Image(systemName: "book.closed.fill")
                            .font(.ds(size: 18))
                            .foregroundStyle(Theme.ink)
                            .frame(width: 44, height: 44)
                            .background(Theme.ocean, in: Circle())
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: "Business use log").font(.ds(size: 15, weight: .semibold)).foregroundStyle(Theme.text)
                            Text(verbatim: "Test sessions, business trips and odometer readings. Kept only on this phone.")
                                .font(.ds(size: 12)).foregroundStyle(Theme.dim)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").font(.ds(size: 13, weight: .semibold)).foregroundStyle(Theme.dim)
                            .accessibilityHidden(true)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
        }
        .sheet(isPresented: $showLog) { BusinessLogView().environmentObject(car) }
    }
}

/// The business use log: the year's numbers, the entries and the CSV export. Shows and edits the saved
/// file only; nothing here uses the network or talks to the car.
struct BusinessLogView: View {
    @EnvironmentObject var car: Car
    @StateObject private var store = BusinessLogStore.shared
    @Environment(\.dismiss) private var dismiss
    @State private var year = Calendar.current.component(.year, from: Date())
    @State private var draft: BusinessLogDraft?
    @State private var deleting: BusinessLogEntry?
    @State private var exporting = false
    /// Made when Export is tapped, not each time the page is drawn.
    @State private var export: CsvDocument?
    @State private var saveFailed = false

    var body: some View {
        let settings = car.settings
        let calendar = Calendar.current
        let inYear = BusinessLog.entries(store.entries, in: year, calendar)
        let summary = BusinessLog.yearSummary(store.entries, year: year, calendar: calendar)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                header
                yearChips.padding(.top, 14)

                SectionTitle("Year \(String(year))")
                HStack(spacing: 10) {
                    Tile(label: "Business distance", value: Format.distance(summary.businessKm, settings, decimals: 1), accent: Theme.aqua)
                    Tile(label: "Total distance", value: Format.distance(summary.totalKm, settings, decimals: 1),
                         caption: Self.totalCaption(summary, settings), accent: Theme.cyan)
                }
                HStack(spacing: 10) {
                    Tile(label: "Business share", value: summary.businessShare.map { Format.n($0 * 100, 1) + " %" }, accent: Theme.violet)
                    Tile(label: "Trips", value: String(summary.trips), accent: Theme.cyan)
                    Tile(label: "Test sessions", value: String(summary.testSessions), accent: Theme.good)
                }
                .padding(.top, 10)

                VStack(spacing: 10) {
                    GhostButton(title: "Log a test session") { start(.testSession) }
                    GhostButton(title: "Log a business trip") { start(.businessTrip) }
                    GhostButton(title: "Log an odometer reading") { start(.odometerReading) }
                }
                .padding(.top, 18)

                SectionTitle(inYear.isEmpty ? "Nothing logged in \(String(year))" : "Entries")
                if inYear.isEmpty {
                    Text(verbatim: "Log an odometer reading on the first and last day of the year, and each business trip or test session as it happens.")
                        .font(.ds(size: 13)).foregroundStyle(Theme.dim)
                        .fixedSize(horizontal: false, vertical: true)
                }
                LazyVStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(inYear.reversed())) { e in
                        BusinessLogRow(entry: e, settings: settings,
                                       onEdit: { draft = BusinessLogDraft(editing: e, miles: settings.useMiles) },
                                       onDelete: { deleting = e })
                    }
                }
                .animation(.easeInOut, value: inYear)

                if !inYear.isEmpty {
                    GradientButton(title: "Export CSV") {
                        export = CsvDocument(text: BusinessLog.csv(inYear, miles: settings.useMiles))
                        exporting = true
                    }
                    .padding(.top, 20)
                }

                Text(verbatim: "Kept only on this phone: nothing here is sent anywhere. It is a record of what you enter, not tax advice.")
                    .font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 18)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 24)
            .readableColumn()
        }
        .scrollIndicators(.hidden)
        .background(Theme.background.ignoresSafeArea())
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.bg)
        .onAppear { store.loadIfNeeded() }
        .sheet(item: $draft) { d in
            BusinessLogEditor(draft: d, miles: settings.useMiles) { entry, isNew in
                guard isNew ? store.add(entry) : store.update(entry) else { return false }
                // Show the year the entry landed in, e.g. a reading entered for last December.
                year = BusinessLog.year(of: entry, calendar)
                return true
            }
        }
        // The system adds ".csv": OceanLive-business-log-2026.csv
        .fileExporter(isPresented: $exporting, document: export,
                      contentType: .commaSeparatedText, defaultFilename: "OceanLive-business-log-\(String(year))") { _ in export = nil }
        // The entry is handed to the buttons by the alert: closing the alert clears `deleting`, and that
        // may happen before the button's action runs.
        .alert(Text(verbatim: "Delete this entry?"), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
               presenting: deleting) { e in
            Button(role: .destructive) {
                if !store.delete(e.id) { saveFailed = true }
            } label: { Text(verbatim: "Delete") }
            Button(role: .cancel) {} label: { Text(verbatim: "Cancel") }
        } message: { _ in
            Text(verbatim: "It is removed from the log on this phone. This can't be undone.")
        }
        .alert(Text(verbatim: "Couldn't save"), isPresented: $saveFailed) {
            Button(role: .cancel) {} label: { Text(verbatim: "OK") }
        } message: {
            Text(verbatim: "The log file couldn't be written. Nothing was changed.")
        }
    }

    private var header: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "Business use log").font(.ds(size: 22, weight: .bold)).foregroundStyle(Theme.text)
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: "\(store.entries.count) entries · kept only on this phone")
                    .font(.ds(size: 13)).foregroundStyle(Theme.dim)
            }
            Spacer()
            Button { dismiss() } label: {
                Image(systemName: "xmark.circle.fill").font(.ds(size: 24)).foregroundStyle(Theme.dim)
            }
            .accessibilityLabel(Text(verbatim: "Close"))
        }
        .padding(.top, 20)
    }

    /// Every year with an entry, plus this year, newest first.
    private var yearChips: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(BusinessLog.years(store.entries), id: \.self) { y in
                    let selected = y == year
                    Button { withAnimation(.easeInOut(duration: 0.2)) { year = y } } label: {
                        Text(verbatim: String(y))
                            .font(.ds(size: 13, weight: .semibold))
                            .foregroundStyle(selected ? Theme.aqua : Theme.dim)
                            .padding(.horizontal, 16).padding(.vertical, 8)
                            // Tint on top of the card ground (a later .background draws behind an earlier one).
                            .background(selected ? Theme.aqua.opacity(0.18) : Color.clear, in: Capsule())
                            .background(Theme.card, in: Capsule())
                            .overlay(Capsule().stroke(selected ? Theme.aqua : Theme.edge, lineWidth: 1))
                            // 44 pt tap area; the visible chip keeps its size.
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            .padding(.vertical, 1)
        }
        .scrollIndicators(.hidden)
    }

    /// "12345 mi → 20000 mi", or what is missing for a total.
    static func totalCaption(_ summary: BusinessYearSummary, _ settings: Settings) -> String {
        guard summary.totalKm != nil, let first = Format.distance(summary.firstOdometerKm, settings),
              let last = Format.distance(summary.lastOdometerKm, settings) else { return "Needs two odometer readings" }
        return first + " → " + last
    }

    /// Opens the form for a new entry. The odometer comes from the car's latest reading (this connection, or
    /// the one saved when the app last lost the car); a trip starts from the latest value in the log.
    private func start(_ kind: BusinessLogKind) {
        let miles = car.settings.useMiles
        let carKm = car.state.snapshot.odometerKm ?? ParkedStore.loadAnchor()?.odometerKm
        if kind == .businessTrip {
            draft = BusinessLogDraft(new: kind, startKm: BusinessLog.latestOdometerKm(store.entries), endKm: carKm, miles: miles)
        } else {
            draft = BusinessLogDraft(new: kind, startKm: carKm, miles: miles)
        }
    }
}

/// One entry in the list. Tap to open it for the odometer values, the notes, and Edit and Delete.
private struct BusinessLogRow: View {
    let entry: BusinessLogEntry
    let settings: Settings
    let onEdit: () -> Void
    let onDelete: () -> Void
    @State private var open = false

    private var color: Color {
        switch entry.kind {
        case .testSession: return Theme.good
        case .businessTrip: return Theme.cyan
        case .odometerReading: return Theme.violet
        }
    }

    private var title: String {
        switch entry.kind {
        case .businessTrip:
            guard entry.startOdometerKm != nil, entry.endOdometerKm != nil else { return entry.kind.label + " · end odometer missing" }
            return entry.kind.label + " · " + (Format.distance(BusinessLog.businessKm(entry), settings, decimals: 1) ?? "—")
        case .odometerReading:
            return entry.kind.label + " · " + (Format.distance(entry.startOdometerKm, settings, decimals: 1) ?? "—")
        case .testSession:
            return entry.kind.label
        }
    }

    private var subtitle: String {
        var parts = [Format.date(entry.time).formatted(date: .abbreviated, time: .shortened)]
        if !entry.purpose.isEmpty { parts.append(entry.purpose) }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        let e = entry
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Circle().fill(color).frame(width: 10, height: 10)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title).font(.ds(size: 15, weight: .semibold)).foregroundStyle(Theme.text)
                    Text(verbatim: subtitle).font(.ds(size: 12)).foregroundStyle(Theme.dim)
                        .lineLimit(open ? nil : 2)
                }
                Spacer(minLength: 0)
            }
            if open {
                VStack(alignment: .leading, spacing: 0) {
                    if e.kind == .businessTrip {
                        KeyValue("Odometer at start", Format.distance(e.startOdometerKm, settings, decimals: 1))
                        KeyValue("Odometer at end", Format.distance(e.endOdometerKm, settings, decimals: 1))
                    } else {
                        KeyValue("Odometer", Format.distance(e.startOdometerKm, settings, decimals: 1))
                    }
                    if !e.notes.isEmpty {
                        Text(verbatim: e.notes).font(.ds(size: 13)).foregroundStyle(Theme.dim).padding(.top, 6)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    HStack(spacing: 24) {
                        Button(action: onEdit) { Text(verbatim: "Edit") }
                            .font(.ds(size: 13, weight: .semibold)).foregroundStyle(Theme.aqua)
                            .frame(minHeight: 44)
                        Button(role: .destructive, action: onDelete) { Text(verbatim: "Delete") }
                            .font(.ds(size: 13)).foregroundStyle(Theme.bad)
                            .frame(minHeight: 44)
                    }
                    .padding(.top, 4)
                }
                .padding(.top, 10)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .padding(14)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.edge, lineWidth: 1))
        .contentShape(Rectangle())
        .onTapGesture { withAnimation(.easeInOut(duration: 0.25)) { open.toggle() } }
    }
}

/// The add/edit sheet. `onSave` returns false when the log file couldn't be written.
private struct BusinessLogEditor: View {
    @State private var draft: BusinessLogDraft
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss
    private let miles: Bool
    private let onSave: (BusinessLogEntry, Bool) -> Bool

    init(draft: BusinessLogDraft, miles: Bool, onSave: @escaping (BusinessLogEntry, Bool) -> Bool) {
        _draft = State(initialValue: draft)
        self.miles = miles
        self.onSave = onSave
    }

    private var unit: String { miles ? "mi" : "km" }

    private var title: String {
        switch draft.kind {
        case .testSession: return draft.isNew ? "Log a test session" : "Edit test session"
        case .businessTrip: return draft.isNew ? "Log a business trip" : "Edit business trip"
        case .odometerReading: return draft.isNew ? "Log an odometer reading" : "Edit odometer reading"
        }
    }

    private var purposeHint: String {
        switch draft.kind {
        case .testSession: return "What was tested, e.g. firmware update on the parked car"
        case .businessTrip: return "Where to and why, e.g. supplier visit"
        case .odometerReading: return "Optional, e.g. first day of the year"
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button { dismiss() } label: {
                    Text(verbatim: "Cancel").font(.ds(size: 15)).foregroundStyle(Theme.dim)
                        .frame(minWidth: 44, minHeight: 44)
                }
                Spacer()
                Button { save() } label: {
                    Text(verbatim: "Save").font(.ds(size: 15, weight: .semibold)).foregroundStyle(Theme.aqua)
                        .frame(minWidth: 44, minHeight: 44)
                }
            }
            .padding(.horizontal, 18)
            .padding(.top, 4)

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: title)
                        .font(.ds(size: 22, weight: .bold)).foregroundStyle(Theme.text)
                        .accessibilityAddTraits(.isHeader)

                    CardBox {
                        DatePicker(selection: $draft.date, displayedComponents: [.date, .hourAndMinute]) {
                            Text(verbatim: "Date and time").font(.ds(size: 15)).foregroundStyle(Theme.text)
                        }
                        .tint(Theme.aqua)
                        .padding(.bottom, 8)

                        if draft.kind == .businessTrip {
                            BusinessLogField(label: "Odometer at start (\(unit))", text: $draft.startText, keyboard: .decimalPad)
                            BusinessLogField(label: "Odometer at end (\(unit))", text: $draft.endText, keyboard: .decimalPad)
                        } else {
                            BusinessLogField(label: "Odometer (\(unit))", text: $draft.startText, keyboard: .decimalPad)
                        }
                        Text(verbatim: "Filled in from the car's last known reading when there is one. Check it against the dash.")
                            .font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 2).padding(.bottom, 8)
                            .fixedSize(horizontal: false, vertical: true)

                        BusinessLogField(label: "Business purpose", hint: purposeHint, text: $draft.purpose)
                        BusinessLogField(label: "Notes", hint: "Optional", text: $draft.notes, multiline: true)
                    }
                    .padding(.top, 14)

                    if let problem {
                        Text(verbatim: problem).font(.ds(size: 13)).foregroundStyle(Theme.warn).padding(.top, 10)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    GradientButton(title: "Save") { save() }.padding(.top, 18)
                }
                .padding(.horizontal, 18)
                .padding(.bottom, 24)
                .readableColumn()
            }
            .scrollIndicators(.hidden)
            // The number pad has no return key: dragging the page puts the keyboard away.
            .scrollDismissesKeyboard(.interactively)
        }
        .background(Theme.background.ignoresSafeArea())
        .presentationBackground(Theme.bg)
        .onChange(of: draft) { _, _ in problem = nil }
    }

    private func save() {
        switch draft.build(miles: miles) {
        case .failure(let p):
            problem = p.message
            UIAccessibility.post(notification: .announcement, argument: p.message)
        case .success(let entry):
            if onSave(entry, draft.isNew) {
                dismiss()
            } else {
                problem = "The log file couldn't be written. Nothing was saved."
            }
        }
    }
}

/// A labelled text field in the look of the Settings fields.
private struct BusinessLogField: View {
    let label: String
    var hint = ""
    @Binding var text: String
    var keyboard: UIKeyboardType = .default
    var multiline = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: label).font(.ds(size: 12, weight: .medium)).foregroundStyle(Theme.dim).accessibilityHidden(true)
            Group {
                if multiline {
                    TextField(text: $text, prompt: prompt, axis: .vertical) { Text(verbatim: label) }
                        .lineLimit(3...8)
                } else {
                    TextField(text: $text, prompt: prompt) { Text(verbatim: label) }
                        .keyboardType(keyboard)
                        .submitLabel(.done)
                }
            }
            .foregroundStyle(Theme.text)
            .padding(12)
            .background(Theme.bg, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.edge, lineWidth: 1))
        }
        .padding(.vertical, 4)
    }

    private var prompt: Text? {
        hint.isEmpty ? nil : Text(verbatim: hint).foregroundStyle(Theme.dim.opacity(0.7))
    }
}
