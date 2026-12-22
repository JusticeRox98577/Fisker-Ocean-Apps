import SwiftUI
import UniformTypeIdentifiers

private struct PendingAction: Identifiable {
    let action: CarAction
    let ecus: [Ecu]
    var id: String { (action == .clear ? "c" : "r") + ecus.map(\.code).joined() }
}

struct FaultsView: View {
    @EnvironmentObject var car: Car
    @State private var confirm: PendingAction?
    @State private var importing = false
    @State private var importMessage: String?
    @State private var importOk = false
    @State private var readingImport = false
    @State private var pastScan: SavedScan?

    var body: some View {
        Page(title: String(localized: "Faults"), band: true) {
            let scan = car.faults
            let state = car.state
            SectionTitle(String(localized: "Fault codes"))
            CardBox {
                Text("Reads stored fault codes from \(Ecus.scanList.count) modules in the car. Reading changes nothing.")
                    .font(.ds(size: 13)).foregroundStyle(Theme.dim)
                Group {
                    if scan.running {
                        Text("Checking \(scan.current ?? "…")").foregroundStyle(Theme.text)
                        MeterBar(fraction: Double(scan.progress) / Double(Swift.max(scan.total, 1))).padding(.top, 8)
                        Text("\(scan.progress) of \(scan.total) · about a minute")
                            .font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 6)
                        Button("Cancel") { car.cancelFaultScan() }
                            .font(.ds(size: 15, weight: .semibold)).foregroundStyle(scan.stopping ? Theme.dim : Theme.aqua)
                            .disabled(scan.stopping)
                            .padding(.top, 10)
                    } else if !state.connected {
                        Text("Connect to the car first.").foregroundStyle(Theme.warn)
                    } else {
                        GradientButton(title: scan.finishedAt == nil ? String(localized: "Scan all modules") : String(localized: "Scan again"), enabled: !car.action.running && !car.versions.running) {
                            car.scanFaults()
                        }
                    }
                }
                .padding(.top, 14)
                if let error = scan.error { Text(error).foregroundStyle(Theme.bad).padding(.top, 8) }
            }
            .animation(.easeInOut, value: scan.running)

            ActionCard()

            if scan.finishedAt != nil || scan.running {
                Results(confirm: $confirm)
            }

            if !car.pastScans.isEmpty {
                PastScans(open: $pastScan)
            }

            SectionTitle(String(localized: "Code descriptions"))
            CardBox {
                Text("Standard codes and the Ocean codes documented from real cars have built-in descriptions. Other Fisker-specific codes are described from the code itself: which module reported it and how it failed. Import a description list (CSV, or JSON with names, causes and repair steps) and it takes priority. You can import several; the more detailed source wins for each code. Lists stay on this phone.")
                    .font(.ds(size: 13)).foregroundStyle(Theme.dim)
                GhostButton(title: car.importedCount > 0 ? String(localized: "Import more descriptions") : String(localized: "Import descriptions")) { importing = true }
                    .disabled(readingImport)
                    .padding(.top, 12)
                if readingImport { ProgressView().tint(Theme.aqua).padding(.top, 8) }
                if let m = importMessage {
                    Text(m).font(.ds(size: 12)).foregroundStyle(importOk ? Theme.good : Theme.warn).padding(.top, 8)
                }
                if car.importedCount > 0 {
                    Text("\(car.importedCount) imported descriptions loaded.").font(.ds(size: 12)).foregroundStyle(Theme.good).padding(.top, 8)
                    Button("Remove imported descriptions") { car.clearImportedDescriptions(); importMessage = nil }
                        .font(.ds(size: 13)).foregroundStyle(Theme.bad).padding(.top, 8)
                }
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.json, .commaSeparatedText, .plainText, .data]) { result in
            guard case .success(let url) = result else { return }
            readingImport = true
            importMessage = nil
            Task {
                if let n = await car.importDescriptions(from: url) {
                    importMessage = String(localized: "Imported \(n) descriptions")
                    importOk = true
                } else {
                    importMessage = String(localized: "No fault codes found in that file. Use CSV (code,description) or JSON.")
                    importOk = false
                }
                readingImport = false
            }
        }
        .alert(item: $confirm) { p in confirmAlert(p) }
        .sheet(item: $pastScan) { PastScanSheet(scan: $0) }
    }

    private func confirmAlert(_ p: PendingAction) -> Alert {
        // Ocean Live checks this from its own readings too, and stops if power starts flowing or the car moves.
        let parked = String(localized: "The car must be in Park and unplugged, with the climate off. Keep your foot on the brake.")
        switch p.action {
        case .clear:
            let title = p.ecus.count == 1 ? String(localized: "Clear codes in \(p.ecus[0].name)?") : String(localized: "Clear codes in \(p.ecus.count) modules?")
            let slow = p.ecus.count > 15 ? String(localized: "This goes through every module one by one and takes a couple of minutes.") + "\n\n" : ""
            return Alert(
                title: Text(title),
                message: Text(slow + String(localized: "This erases the stored fault history a workshop would use, so do it after the problem is fixed or after you've shared the report.\n\nCodes for faults that are still there will come back straight away.") + "\n\n" + parked),
                primaryButton: .destructive(Text("Clear codes")) { car.clearCodes(p.ecus) },
                secondaryButton: .cancel()
            )
        case .restart:
            return Alert(
                title: Text("Restart \(p.ecus[0].name)?"),
                message: Text(String(localized: "The module turns off and back on. Its features stop for a few seconds and screens or warning lights may flicker. It's a restart, not a repair, and settings normally stay as they are.") + "\n\n" + parked),
                primaryButton: .default(Text("Restart")) { if let e = p.ecus.first { car.restartModule(e) } },
                secondaryButton: .cancel()
            )
        }
    }
}

private struct Results: View {
    @EnvironmentObject var car: Car
    @Binding var confirm: PendingAction?
    @State private var activeFirst = false

    var body: some View {
        let scan = car.faults
        let codes = scan.codes
        let active = codes.filter { $0.state == .active }.count
        let answered = scan.modules.values.filter { $0 == "ok" || $0 == "incomplete" }.count
        let blocked = car.changeBlockedReason
        let canSort = scan.finishedAt != nil && !scan.running && active > 0
        let sorting = activeFirst && canSort
        let split = Dtcs.activeFirst(codes)
        let newIds = scan.changes.newIds

        SectionTitle(String(localized: "Results"))
        HStack(spacing: 10) {
            Button {
                withAnimation(.easeInOut(duration: 0.3)) { activeFirst.toggle() }
            } label: {
                Tile(label: String(localized: "Active now"), value: "\(active)", caption: canSort ? (sorting ? String(localized: "listed first") : String(localized: "tap to list")) : nil,
                     accent: active > 0 ? Theme.bad : answered > 0 ? Theme.good : Theme.dim, captionColor: sorting ? Theme.bad : Theme.dim)
                    .overlay(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .stroke(Theme.bad.opacity(sorting ? 0.7 : 0), lineWidth: 1.5)
                    )
                    .animation(.easeInOut(duration: 0.3), value: sorting)
            }
            .buttonStyle(PressStyle())
            .disabled(!canSort)
            Tile(label: String(localized: "Stored"), value: "\(codes.count - active)", accent: Theme.warn)
            Tile(label: String(localized: "Modules"), value: "\(answered)", caption: String(localized: "answered"), accent: Theme.cyan)
        }
        ScanNotes(scan: scan)

        let groups = EcuGroup.from(codes)
        if !scan.running {
            VStack(alignment: .leading, spacing: 6) {
                if !groups.isEmpty {
                    GradientButton(title: String(localized: "Clear codes in all \(groups.count) modules"), enabled: blocked == nil, gradient: Theme.danger) {
                        confirm = PendingAction(action: .clear, ecus: groups.map(\.ecu))
                    }
                }
                if let blocked { Text(blocked).font(.ds(size: 12)).foregroundStyle(Theme.warn) }
                if scan.finishedAt != nil {
                    Button("Clear every module (\(Ecus.scanList.count)), including ones that showed nothing") {
                        confirm = PendingAction(action: .clear, ecus: Ecus.scanList)
                    }
                    .font(.ds(size: 13))
                    .foregroundStyle(blocked == nil ? Theme.bad : Theme.dim)
                    .disabled(blocked != nil)
                }
            }
            .padding(.top, 14)
        }

        if sorting {
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: String(localized: "Active now").uppercased(with: Locale.current) + " · \(split.active.count)")
                    .font(.ds(size: 11, weight: .semibold)).tracking(1.2).foregroundStyle(Theme.bad)
                    .padding(.top, 18).padding(.bottom, 6).padding(.leading, 4)
                VStack(spacing: 8) {
                    ForEach(split.active) { CodeRow(dtc: $0, isNew: newIds.contains($0.id), showModule: true) }
                }
            }
            .transition(.opacity.combined(with: .move(edge: .top)))
        }

        ForEach(EcuGroup.from(sorting ? split.rest : codes)) { group in
            HStack {
                Text(verbatim: "\(group.ecu.name.uppercased()) · \(group.codes.count)")
                    .font(.ds(size: 11, weight: .semibold)).tracking(1.2).foregroundStyle(Theme.dim)
                Spacer()
                SmallAction(text: String(localized: "Clear"), color: Theme.bad, enabled: blocked == nil) {
                    confirm = PendingAction(action: .clear, ecus: [group.ecu])
                }
                if group.ecu.canRestart {
                    SmallAction(text: String(localized: "Restart"), color: Theme.cyan, enabled: blocked == nil) {
                        confirm = PendingAction(action: .restart, ecus: [group.ecu])
                    }
                }
            }
            .padding(.top, 18).padding(.bottom, 6).padding(.leading, 4)
            VStack(spacing: 8) {
                ForEach(group.codes.sorted { $0.state.rawValue < $1.state.rawValue }) { CodeRow(dtc: $0, isNew: newIds.contains($0.id)) }
            }
        }

        if scan.finishedAt != nil && !scan.running {
            VersionsCard()
        }

        if !codes.isEmpty || !scan.changes.cleared.isEmpty || !car.versions.list.isEmpty {
            ShareReport(title: String(localized: "Share report"), vin: car.state.vin, scan: scan, versions: car.versions.list)
        }
    }
}

/// The share button and its VIN switch. Its own view, so the report text is only built again when the scan changes,
/// not with every reading from the car.
private struct ShareReport: View {
    let title: String
    let vin: String?
    let scan: FaultScan
    let versions: [ModuleVersion]
    @State private var fullVin = false

    var body: some View {
        VStack(spacing: 10) {
            if vin != nil { FullVinToggle(on: $fullVin) }
            ShareLink(item: faultReport(vin: BatteryReport.sharedVin(vin, full: fullVin), scan: scan, versions: versions)) {
                Text(title)
                    .font(.ds(size: 15, weight: .semibold)).foregroundStyle(Theme.aqua)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.aqua.opacity(0.4), lineWidth: 1))
            }
        }
        .padding(.top, 18)
    }
}

/// Reports are often posted in public, so they leave most of the VIN out unless this is on.
struct FullVinToggle: View {
    @Binding var on: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Toggle("Include the full VIN", isOn: $on)
                .font(.ds(size: 14)).foregroundStyle(Theme.text).tint(Theme.cyan)
            Text("Off, only its last 6 characters are in the report. Turn it on for a workshop or a buyer, not for a public post.")
                .font(.ds(size: 12)).foregroundStyle(Theme.dim)
        }
    }
}

/// Scan time, incomplete lists, what changed since the last scan, and the all-clear card.
private struct ScanNotes: View {
    let scan: FaultScan

    var body: some View {
        let changes = scan.changes
        if let at = scan.finishedAt {
            Text("Scanned \(Format.date(at).formatted(date: .abbreviated, time: .shortened))")
                .font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 8)
        }
        let incomplete = scan.modules.filter { $0.value == "incomplete" }.keys.sorted()
        if !incomplete.isEmpty {
            Text("Some lists may be incomplete (\(incomplete.joined(separator: ", "))). Scanning again usually fills them in.")
                .font(.ds(size: 12)).foregroundStyle(Theme.warn).padding(.top, 6)
        }
        if !scan.running && changes.since != nil {
            Group {
                if !changes.newIds.isEmpty {
                    Text("\(changes.newIds.count) new codes since the last scan.")
                        .foregroundStyle(Theme.aqua)
                } else if changes.cleared.isEmpty && !changes.partial {
                    Text("Same codes as the last scan.").foregroundStyle(Theme.dim)
                } else if changes.cleared.isEmpty {
                    Text("No changes found, but some modules couldn't be compared with an earlier scan.").foregroundStyle(Theme.dim)
                }
            }
            .font(.ds(size: 12)).padding(.top, 6)
        }
        if scan.codes.isEmpty && scan.finishedAt != nil {
            CardBox(glow: Theme.good) { Text("No fault codes stored in any module that answered.").foregroundStyle(Theme.good) }
                .padding(.top, 12)
        }
        if !scan.running && !changes.cleared.isEmpty {
            ClearedCard(cleared: changes.cleared, since: changes.since)
                .padding(.top, 12)
                .transition(.opacity.combined(with: .scale(scale: 0.98)))
        }
    }
}

private struct ClearedCard: View {
    let cleared: [SavedCode]
    let since: Int64?

    var body: some View {
        CardBox(glow: Theme.good) {
            Text("Cleared since last scan").font(.ds(size: 15, weight: .semibold)).foregroundStyle(Theme.good)
            if let since {
                Text("These were there on \(Format.date(since).formatted(date: .abbreviated, time: .shortened)) and are gone now.")
                    .font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 4)
            }
            ForEach(cleared, id: \.key) { c in
                ClearedRow(code: c)
            }
        }
    }
}

private struct ClearedRow: View {
    let code: SavedCode

    var body: some View {
        let d = code.dtc
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(d.code).font(.ds(size: 12, weight: .semibold, design: .monospaced)).foregroundStyle(Theme.good)
            VStack(alignment: .leading, spacing: 1) {
                Text(d.info.title).font(.ds(size: 13)).foregroundStyle(Theme.text)
                Text(d.ecu.name).font(.ds(size: 11)).foregroundStyle(Theme.dim)
            }
        }
        .padding(.top, 10)
    }
}

private struct VersionsCard: View {
    @EnvironmentObject var car: Car

    var body: some View {
        let v = car.versions
        SectionTitle(String(localized: "Module versions"))
        CardBox {
            if v.running {
                Text("Reading \(v.current ?? "…")").foregroundStyle(Theme.text)
                MeterBar(fraction: Double(v.progress) / Double(Swift.max(v.total, 1))).padding(.top, 8)
                Text("\(v.progress) of \(v.total)").font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 6)
            } else if v.list.isEmpty {
                Text("Reads the software version and part number of each module that answered. Reading changes nothing.")
                    .font(.ds(size: 13)).foregroundStyle(Theme.dim)
                if v.finishedAt != nil {
                    Text("No module shared its version.").font(.ds(size: 12)).foregroundStyle(Theme.warn).padding(.top, 8)
                }
            }
            ForEach(v.list) { VersionRow(m: $0) }
            if !v.running {
                if car.state.connected {
                    GhostButton(title: v.list.isEmpty ? String(localized: "Read module versions") : String(localized: "Read versions again")) { car.readModuleVersions() }
                        .disabled(car.action.running)
                        .padding(.top, 12)
                } else if v.list.isEmpty {
                    Text("Connect to the car first.").foregroundStyle(Theme.warn).padding(.top, 12)
                }
            }
            if let e = v.error { Text(e).font(.ds(size: 12)).foregroundStyle(Theme.bad).padding(.top, 8) }
        }
        .animation(.easeInOut, value: v.running)
    }
}

private struct VersionRow: View {
    let m: ModuleVersion

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(m.name).font(.ds(size: 14, weight: .semibold)).foregroundStyle(Theme.text)
            ForEach(Array(m.lines.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline) {
                    Text(line.0).font(.ds(size: 12)).foregroundStyle(Theme.dim)
                    Spacer(minLength: 12)
                    Text(line.1).font(.ds(size: 12, design: .monospaced)).foregroundStyle(Theme.text.opacity(0.88))
                        .multilineTextAlignment(.trailing)
                        .textSelection(.enabled)
                }
            }
        }
        .padding(.vertical, 8)
        .transition(.opacity)
    }
}

private struct PastScans: View {
    @EnvironmentObject var car: Car
    @Binding var open: SavedScan?
    @State private var showAll = false

    var body: some View {
        let scans = Array(car.pastScans.reversed())
        let shown = showAll ? scans : Array(scans.prefix(8))
        SectionTitle(String(localized: "Past scans"))
        CardBox {
            ForEach(shown) { s in
                Button { open = s } label: { PastScanRow(scan: s) }
                    .buttonStyle(PressStyle())
            }
            if scans.count > 8 {
                Button(showAll ? String(localized: "Show fewer") : String(localized: "Show all \(scans.count)")) {
                    withAnimation(.easeInOut(duration: 0.3)) { showAll.toggle() }
                }
                .font(.ds(size: 13)).foregroundStyle(Theme.aqua).padding(.top, 6)
            }
        }
    }
}

private struct PastScanRow: View {
    let scan: SavedScan

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(Format.date(scan.time).formatted(date: .abbreviated, time: .shortened))
                    .font(.ds(size: 14)).foregroundStyle(Theme.text)
                HStack(spacing: 0) {
                    Text("\(scan.active) active").foregroundStyle(scan.active > 0 ? Theme.bad : Theme.dim)
                    Text(verbatim: "  ·  ").foregroundStyle(Theme.dim)
                    Text("\(scan.stored) stored").foregroundStyle(Theme.dim)
                }
                .font(.ds(size: 12))
            }
            Spacer()
            Image(systemName: "chevron.right").font(.ds(size: 12, weight: .semibold)).foregroundStyle(Theme.dim)
        }
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }
}

/// A saved scan, read-only.
private struct PastScanSheet: View {
    let scan: SavedScan
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                header
                PastScanCodes(scan: scan)
                if let versions = scan.versions, !versions.isEmpty {
                    SectionTitle(String(localized: "Module versions"))
                    CardBox { ForEach(versions) { VersionRow(m: $0) } }
                }
                ShareReport(title: String(localized: "Share this scan"), vin: scan.vin, scan: FaultScan(saved: scan), versions: scan.versions ?? [])
                Text("A saved copy of an earlier scan. Nothing here talks to the car.")
                    .font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 12)
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 24)
            .readableColumn()
        }
        .scrollIndicators(.hidden)
        .background(Theme.background.ignoresSafeArea())
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.bg)
    }

    private var header: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Past scan").font(.ds(size: 22, weight: .bold)).foregroundStyle(Theme.text)
                Text(Format.date(scan.time).formatted(date: .abbreviated, time: .shortened))
                    .font(.ds(size: 13)).foregroundStyle(Theme.dim)
                if let vin = scan.vin {
                    Text(verbatim: "VIN " + vin).font(.ds(size: 12, design: .monospaced)).foregroundStyle(Theme.dim)
                }
            }
            Spacer()
            Button("Done") { dismiss() }.font(.ds(size: 15, weight: .semibold)).foregroundStyle(Theme.aqua)
        }
        .padding(.top, 22).padding(.bottom, 14)
    }
}

private struct PastScanCodes: View {
    let scan: SavedScan

    var body: some View {
        let codes = scan.dtcs
        let answered = scan.answered
        HStack(spacing: 10) {
            Tile(label: String(localized: "Active"), value: answered > 0 ? "\(scan.active)" : "—",
                 accent: answered == 0 ? Theme.warn : scan.active > 0 ? Theme.bad : Theme.good)
            Tile(label: String(localized: "Stored"), value: "\(scan.stored)", accent: Theme.warn)
            Tile(label: String(localized: "Modules"), value: "\(answered)", caption: String(localized: "answered"), accent: Theme.cyan)
        }
        if answered == 0 {
            CardBox(glow: Theme.warn) { Text("No module answered this scan, so it says nothing about the car.").foregroundStyle(Theme.warn) }
                .padding(.top, 12)
        } else if codes.isEmpty {
            CardBox(glow: Theme.good) { Text("No fault codes stored in any module that answered.").foregroundStyle(Theme.good) }
                .padding(.top, 12)
        }
        ForEach(EcuGroup.from(codes)) { group in
            Text(verbatim: "\(group.ecu.name.uppercased()) · \(group.codes.count)")
                .font(.ds(size: 11, weight: .semibold)).tracking(1.2).foregroundStyle(Theme.dim)
                .padding(.top, 18).padding(.bottom, 6).padding(.leading, 4)
            VStack(spacing: 8) {
                ForEach(group.codes.sorted { $0.state.rawValue < $1.state.rawValue }) { CodeRow(dtc: $0) }
            }
        }
    }
}

private extension FaultScan {
    /// A finished scan rebuilt from history, for its report.
    init(saved: SavedScan) {
        self.init()
        codes = saved.dtcs
        modules = saved.modules
        finishedAt = saved.time
        progress = total
    }
}

private struct EcuGroup: Identifiable {
    let ecu: Ecu
    let codes: [Dtc]
    var id: String { ecu.code }
    var active: Int { codes.filter { $0.state == .active }.count }

    /// Modules with active codes first.
    static func from(_ codes: [Dtc]) -> [EcuGroup] {
        Dictionary(grouping: codes, by: { $0.ecu })
            .map { EcuGroup(ecu: $0.key, codes: $0.value) }
            .sorted { $0.active != $1.active ? $0.active > $1.active : $0.ecu.code < $1.ecu.code }
    }
}

private struct ActionCard: View {
    @EnvironmentObject var car: Car

    var body: some View {
        let run = car.action
        if run.running || !run.outcomes.isEmpty || run.stopReason != nil {
            SectionTitle(run.action == .restart ? String(localized: "Restart") : String(localized: "Clearing codes"))
            CardBox(glow: run.running ? Theme.cyan : nil) {
                if run.running {
                    Text("\(run.action?.label ?? String(localized: "Working")): \(run.current ?? "…")").foregroundStyle(Theme.text)
                    MeterBar(fraction: run.total == 0 ? 0 : Double(run.done) / Double(run.total)).padding(.top, 8)
                    Text("Keep the car parked until this finishes.").font(.ds(size: 12)).foregroundStyle(Theme.dim).padding(.top, 6)
                }
                ForEach(run.outcomes) { OutcomeRow(o: $0) }
                if !run.running {
                    if let reason = run.stopReason {
                        Text(reason).font(.ds(size: 12)).foregroundStyle(Theme.warn).padding(.top, 6)
                    } else if run.outcomes.count < run.total {
                        Text("Stopped early because the car started moving or charging, or the adapter disconnected.")
                            .font(.ds(size: 12)).foregroundStyle(Theme.warn).padding(.top, 6)
                    }
                    Button("Done") { car.dismissActionResults() }.foregroundStyle(Theme.aqua).padding(.top, 8)
                }
            }
            .transition(.opacity.combined(with: .scale(scale: 0.98)))
        }
    }
}

private struct OutcomeRow: View {
    let o: ActionOutcome

    var body: some View {
        let d = describe()
        HStack {
            Text(o.ecu.name).font(.ds(size: 14)).foregroundStyle(Theme.text)
            Spacer()
            Text(d.0).font(.ds(size: 12, weight: .medium)).foregroundStyle(d.1).multilineTextAlignment(.trailing)
        }
        .padding(.vertical, 5)
    }

    private func describe() -> (String, Color) {
        switch o.result {
        case .done:
            if o.action == .restart {
                let stored = o.remaining ?? 0
                let extra = stored > 0 ? " · " + String(localized: "\(stored) codes stored") : ""
                return (String(localized: "Restarted") + extra, Theme.good)
            }
            guard let remaining = o.remaining else { return (String(localized: "Cleared · scan again to confirm"), Theme.good) }
            if remaining == 0 { return (String(localized: "Cleared"), Theme.good) }
            return (String(localized: "Cleared, \(remaining) came back (fault still present)"), Theme.warn)
        case .refused(let nrc):
            if o.result.needsSecurity { return (String(localized: "Needs a security key Ocean Live doesn't have"), Theme.bad) }
            let reason = Uds.nrcText(nrc)
            return (reason.prefix(1).uppercased() + reason.dropFirst(), Theme.bad)
        case .noAnswer:
            return (String(localized: "No answer"), Theme.bad)
        case .unclear:
            return (String(localized: "Unclear reply · scan again to check"), Theme.warn)
        }
    }
}

private struct SmallAction: View {
    let text: String
    let color: Color
    let enabled: Bool
    let action: () -> Void

    var body: some View {
        let c = enabled ? color : Theme.dim
        Button(action: action) {
            Text(text).font(.ds(size: 12, weight: .semibold)).foregroundStyle(c)
                .padding(.horizontal, 12).padding(.vertical, 5)
                .overlay(Capsule().stroke(c.opacity(0.5), lineWidth: 1))
        }
        .disabled(!enabled)
        .buttonStyle(PressStyle())
    }
}

private struct CodeRow: View {
    let dtc: Dtc
    /// Not there in the last scan.
    var isNew = false
    /// Show which module reported it (in the "Active now" list, where codes aren't grouped by module).
    var showModule = false
    @State private var open = false

    var body: some View {
        let info = dtc.info
        let color: Color = dtc.state == .active ? Theme.bad : (dtc.state == .pending || dtc.state == .lamp) ? Theme.warn : Theme.dim
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    if showModule {
                        Text(dtc.ecu.name).font(.ds(size: 11, weight: .semibold)).foregroundStyle(Theme.cyan)
                    }
                    Text(info.title).font(.ds(size: 14, weight: .semibold)).foregroundStyle(Theme.text)
                    HStack(spacing: 0) {
                        Text(dtc.code).font(.ds(size: 12, weight: .semibold, design: .monospaced)).foregroundStyle(Theme.aqua)
                        Text("  ·  " + info.sourceLabel).font(.ds(size: 11)).foregroundStyle(Theme.dim)
                        if let sev = info.severity, sev != .info {
                            Text("  ·  " + sev.label).font(.ds(size: 11, weight: .semibold))
                                .foregroundStyle(sev == .critical ? Theme.bad : Theme.warn)
                        }
                    }
                    .lineLimit(1).minimumScaleFactor(0.8)
                    if let note = info.note { Text(note).font(.ds(size: 12)).foregroundStyle(Theme.warn).padding(.top, 3) }
                    if info.hasDetails && !open {
                        Text("Tap for causes and fixes").font(.ds(size: 11)).foregroundStyle(Theme.cyan).padding(.top, 4)
                    }
                }
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 4) {
                    // Solid card ground with a coloured edge: coloured text on a tint of itself fell below 4.5:1.
                    Text(dtc.state.label).font(.ds(size: 11, weight: .semibold)).foregroundStyle(color)
                        .padding(.horizontal, 10).padding(.vertical, 4)
                        .background(Theme.card, in: Capsule())
                        .overlay(Capsule().stroke(color.opacity(0.55), lineWidth: 1))
                    if isNew {
                        Text("New").font(.ds(size: 11, weight: .bold)).foregroundStyle(Theme.ink)
                            .padding(.horizontal, 10).padding(.vertical, 4)
                            .background(Theme.violet, in: Capsule())
                    }
                }
            }
            if open {
                VStack(alignment: .leading, spacing: 0) {
                    if let impact = info.impact { DetailBlock(heading: String(localized: "What it affects"), items: [impact], numbered: false) }
                    if !info.causes.isEmpty { DetailBlock(heading: String(localized: "Possible causes"), items: info.causes, numbered: false) }
                    if !info.steps.isEmpty { DetailBlock(heading: String(localized: "How it's fixed"), items: info.steps, numbered: info.steps.count > 1) }
                    Text("Repair steps are for a qualified technician. High-voltage parts are dangerous to work on.")
                        .font(.ds(size: 11)).foregroundStyle(Theme.dim).padding(.top, 4)
                }
                .padding(.top, 10)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .padding(12)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture {
            if info.hasDetails { withAnimation(.easeInOut(duration: 0.25)) { open.toggle() } }
        }
    }
}

private struct DetailBlock: View {
    let heading: String
    let items: [String]
    let numbered: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(heading).font(.ds(size: 12, weight: .semibold)).foregroundStyle(Theme.aqua)
            ForEach(Array(items.enumerated()), id: \.offset) { i, t in
                HStack(alignment: .top, spacing: 0) {
                    Text(verbatim: numbered ? "\(i + 1)." : "•").font(.ds(size: 12)).foregroundStyle(Theme.dim).frame(width: 18, alignment: .leading)
                    Text(t).font(.ds(size: 12)).foregroundStyle(Theme.text.opacity(0.88))
                }
            }
        }
        .padding(.bottom, 6)
    }
}

func faultReport(vin: String?, scan: FaultScan, versions: [ModuleVersion] = []) -> String {
    func date(_ ms: Int64) -> String { Format.date(ms).formatted(date: .abbreviated, time: .shortened) }
    var out = String(localized: "Ocean Live fault scan") + "\n"
    if let vin { out += "VIN: \(vin)\n" }
    if let at = scan.finishedAt { out += String(localized: "Date: \(date(at))") + "\n" }
    out += "\n"
    let changes = scan.changes
    let groups = Dictionary(grouping: scan.codes, by: { $0.ecu }).sorted { $0.key.code < $1.key.code }
    for (ecu, list) in groups {
        out += "\(ecu.name) (\(ecu.request)):\n"
        for d in list {
            let info = d.info
            let tag = changes.newIds.contains(d.id) ? " [" + String(localized: "NEW") + "]" : ""
            out += "  \(d.code)  \(d.state.label)\(tag) · \(info.title)" + (info.note.map { " (\($0))" } ?? "") + "\n"
            if let impact = info.impact { out += "      " + String(localized: "Affects: \(impact)") + "\n" }
            if !info.causes.isEmpty { out += "      " + String(localized: "Causes: \(info.causes.joined(separator: "; "))") + "\n" }
            if !info.steps.isEmpty { out += "      " + String(localized: "Fix: \(info.steps.joined(separator: "; "))") + "\n" }
        }
    }
    if let since = changes.since {
        out += "\n" + String(localized: "Since the scan on \(date(since)): \(changes.newIds.count) new, \(changes.cleared.count) cleared") + "\n"
        if !changes.cleared.isEmpty {
            out += String(localized: "Cleared since last scan") + ":\n"
            for c in changes.cleared {
                let d = c.dtc
                out += "  \(d.code)  \(d.ecu.name) · \(d.info.title)\n"
            }
        }
    }
    let silent = scan.modules.filter { $0.value != "ok" }.sorted { $0.key < $1.key }
    if !silent.isEmpty {
        out += "\n" + String(localized: "No complete answer from:") + " " + silent.map { "\($0.key) (\($0.value))" }.joined(separator: ", ") + "\n"
    }
    if !versions.isEmpty {
        out += "\n" + String(localized: "Module versions") + ":\n"
        for v in versions {
            out += "  \(v.name) (\(v.ecu)): " + v.lines.map { "\($0.0) \($0.1)" }.joined(separator: " · ") + "\n"
        }
    }
    return out
}
