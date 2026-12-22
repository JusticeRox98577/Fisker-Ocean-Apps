import CoreLocation
import MapKit
import SwiftUI
import UIKit

// "Plan a trip": pick where to go, Fastest or Eco, see the route and the charging stops the car's own planner
// would choose, swap/add/remove chargers, and send it to the car. Driftwood starts it by itself as soon as it's
// on (with Undo on the car) and works out how far to charge at each stop. The same as the Android app's
// ui/TripPlanScreen.kt and ui/TripMap.kt, and the same API as the /plan web page.

/// The phone's position for "From: My location". Asks for permission the first time; a fix from the last
/// 5 minutes is used as it is, else one fresh fix (up to 15 s).
@MainActor
final class TripLocator: NSObject, CLLocationManagerDelegate {
    enum Outcome { case found(CLLocation), denied, failed }

    private let manager = CLLocationManager()
    private var authWaiters: [CheckedContinuation<Void, Never>] = []
    private var fixWaiters: [CheckedContinuation<CLLocation?, Never>] = []
    private var fixRound = 0

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    func current() async -> Outcome {
        if manager.authorizationStatus == .notDetermined {
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
                authWaiters.append(c)
                manager.requestWhenInUseAuthorization()
            }
        }
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways: break
        case .notDetermined: return .failed
        default: return .denied
        }
        if let last = manager.location, Date().timeIntervalSince(last.timestamp) < 300 { return .found(last) }
        let fix = await withCheckedContinuation { (c: CheckedContinuation<CLLocation?, Never>) in
            fixWaiters.append(c)
            guard fixWaiters.count == 1 else { return }
            fixRound += 1
            let round = fixRound
            manager.requestLocation()
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(15))
                if round == self.fixRound { self.finishFix(nil) }
            }
        }
        if let fix { return .found(fix) }
        return .failed
    }

    private func finishFix(_ location: CLLocation?) {
        let waiting = fixWaiters
        fixWaiters = []
        fixRound += 1
        for c in waiting { c.resume(returning: location) }
    }

    private func finishAuth() {
        let waiting = authWaiters
        authWaiters = []
        for c in waiting { c.resume() }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            if self.manager.authorizationStatus != .notDetermined { self.finishAuth() }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let last = locations.last
        Task { @MainActor in self.finishFix(last) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.finishFix(nil) }
    }
}

/// What the planner holds. Kept while the app runs, so closing and opening the page keeps the plan.
@MainActor
final class TripPlanModel: ObservableObject {
    static let shared = TripPlanModel()

    private var owner: String?
    @Published var fromMine = true
    @Published var origin: TripPlace?
    @Published var destination: TripPlace?
    @Published var profile: RouteProfile = .fastest
    @Published var startSoc = TripPlan.defaultStartSoc
    @Published var reserve = TripPlan.defaultReserve
    @Published var stops: [TripStop] = []
    @Published var chargers: [AlongCharger] = []
    @Published var result: TripSuggestion? {
        didSet {
            guard result?.polyline != oldValue?.polyline else { return }
            line = result.map { TripPlan.thin(TripPlan.decodePolyline6($0.polyline)) } ?? []
        }
    }
    /// The route line of `result`, decoded once for the map.
    private(set) var line: [TripPoint] = []
    /// The owner changed the suggested stops: battery changes keep them.
    @Published var custom = false
    @Published var swapIndex = -1
    @Published var fastOnly = true
    @Published var planning = false
    /// Waiting for the phone's position ("My location").
    @Published private(set) var locating = false
    @Published var sending = false
    @Published var message: String?
    /// The trip as last sent (or opened from recent trips); edits go to it with If-Match.
    @Published var sent: SavedTrip?
    @Published var sentAt = Date.distantPast
    @Published var recent: [SavedTrip] = []
    private var seq = 0
    /// The stops `result` is for, to go back to when planning other ones fails.
    private var planned: (stops: [TripStop], custom: Bool) = ([], false)
    /// Goes up when another trip takes this one's place, so a late answer to "send" isn't tied to the new one.
    private var tripRound = 0
    private var mineRound = 0
    private var mineAt = Date.distantPast
    /// How long a position counts as where the phone is.
    private static let mineFor: TimeInterval = 5 * 60
    private let locator = TripLocator()

    private var api: TripAPI { TripAPI(token: Accounts.shared.token) }

    /// Another account: start fresh.
    func checkOwner(_ owner: String?) {
        guard self.owner != owner else { return }
        self.owner = owner
        reset()
    }

    func reset() {
        fromMine = true
        origin = nil
        destination = nil
        profile = .fastest
        startSoc = TripPlan.defaultStartSoc
        reserve = TripPlan.defaultReserve
        clearResult()
        stopLocating()
        startNew()
        recent = []
        message = nil
    }

    /// Another start or destination: a trip of its own, not a change to the one sent before.
    func startNew() {
        sent = nil
        tripRound += 1
    }

    private func stopLocating() {
        mineRound += 1
        locating = false
    }

    func clearResult() {
        stops = []
        chargers = []
        result = nil
        custom = false
        swapIndex = -1
        seq += 1
        planning = false
    }

    // MARK: Words

    /// Plain words for a failed call.
    nonisolated static func errorText(_ e: TripError) -> String {
        switch e.kind {
        case .offline: return String(localized: "No connection. Check your signal and try again.")
        case .signIn: return String(localized: "Please sign in to Ocean Live again.")
        case .notEnabled: return String(localized: "Trip planning isn't turned on for this account yet.")
        case .conflict: return String(localized: "This trip was changed somewhere else. The latest copy is loaded.")
        case .limit: return String(localized: "Too many tries for today. Try again later.")
        case .gone: return String(localized: "That trip isn't there any more.")
        // the server's own words for what was wrong with the request
        case .invalid, .other: return e.message ?? String(localized: "Something went wrong (\(e.code)). Try again.")
        }
    }

    nonisolated static func refusedText(_ why: TripPlan.Why) -> String {
        switch why {
        case .alreadyStop: return String(localized: "That charger is already a stop.")
        case .tooMany: return String(localized: "A trip can have up to \(TripPlan.maxStops) charging stops. Remove one first.")
        case .gone: return String(localized: "That stop isn't there any more.")
        }
    }

    nonisolated static func statusText(_ s: TripStatus) -> String {
        switch s {
        case .ready, .unknown: return String(localized: "Sent. Your car starts it by itself as soon as it's on. You can undo it on the car.")
        case .pickedUp: return String(localized: "Your car has it.")
        case .started: return String(localized: "Your car started this trip.")
        case .done: return String(localized: "Trip finished.")
        case .dismissed: return String(localized: "Not started. It was undone or turned down.")
        case .replaced: return String(localized: "A newer trip replaced this one.")
        }
    }

    nonisolated static func statusWord(_ s: TripStatus) -> String {
        switch s {
        case .ready, .unknown: return String(localized: "Waiting for car")
        case .pickedUp: return String(localized: "Car has it")
        case .started: return String(localized: "Started")
        case .done: return String(localized: "Finished")
        case .dismissed: return String(localized: "Not started")
        case .replaced: return String(localized: "Replaced")
        }
    }

    // MARK: Calls

    private func failed(_ e: TripError) {
        message = Self.errorText(e)
        // The gateway asks the same account server: if it says the session ended, check here too.
        if e.kind == .signIn { Task { await Accounts.shared.refresh() } }
    }

    func search(_ text: String, near: TripPlace?) async -> TripResult<[(place: TripPlace, detail: String?)]> {
        let r = await api.search(text, near: near)
        if case .failed(let e, _) = r { failed(e) }
        return r
    }

    func loadRecent() async {
        switch await api.recent() {
        case .ok(let list, _): recent = list
        case .failed(let e, _): if recent.isEmpty && e.kind != .offline { failed(e) }
        case .notModified: break
        }
    }

    /// Asks the server's planner. withStops: route through the owner's stops instead of suggesting.
    func plan(withStops: Bool, includeChargers: Bool? = nil) {
        guard let to = destination else { return }
        if withStops && stops.count > TripPlan.maxStops {
            // A request holds no more: never plan with only the first ones, which would drop the last charging stops.
            seq += 1 // an answer still on its way is for the stops before this change
            planning = false
            message = Self.refusedText(.tooMany)
            return
        }
        if fromMine && (origin?.mine != true || Date().timeIntervalSince(mineAt) > Self.mineFor) {
            // "My location" isn't known yet, or it is where the phone was a while ago.
            chooseMine { [weak self] in self?.plan(withStops: withStops, includeChargers: includeChargers) }
            return
        }
        guard let from = origin else { return }
        seq += 1
        let my = seq
        planning = true
        message = nil
        let body = TripPlan.suggestBody(origin: from, destination: to, profile: profile, startSoc: startSoc, reserve: reserve,
                                        stops: withStops ? stops : nil, includeChargers: includeChargers)
        let api = self.api
        Task {
            let r = await api.suggest(body)
            guard my == self.seq else { return }
            self.planning = false
            switch r {
            case .ok(let s, _):
                self.result = s
                if !withStops { self.custom = false }
                self.stops = s.stops
                self.planned = (s.stops, self.custom)
                if !s.chargers.isEmpty || !withStops { self.chargers = s.chargers }
                self.swapIndex = -1
            case .failed(let e, _):
                // The route still on screen is the one through the stops from before.
                if self.result != nil { (self.stops, self.custom) = self.planned }
                self.failed(e)
            case .notModified: break
            }
        }
    }

    /// A battery slider was moved: the plan on screen, or the one still being worked out, is for other percentages.
    func batteryChanged() {
        if result != nil {
            plan(withStops: custom, includeChargers: false)
        } else if planning {
            // The first answer, chargers included, is dropped for this one.
            plan(withStops: custom, includeChargers: true)
        }
    }

    func stopsChanged(_ c: TripPlan.Change) {
        switch c {
        case .refused(let why): message = Self.refusedText(why)
        case .ok(let next):
            message = nil
            stops = next
            custom = true
            swapIndex = -1
            plan(withStops: true)
        }
    }

    /// Start, destination or route type changed: the old stops don't fit, so ask for new suggestions.
    func routeChanged() {
        clearResult()
        plan(withStops: false)
    }

    /// "From: My location". `then`: what to do once the location is known (default: plan afresh).
    func chooseMine(then: (() -> Void)? = nil) {
        fromMine = true
        mineRound += 1
        let my = mineRound
        locating = true
        message = nil
        Task {
            let outcome = await self.locator.current()
            // Another start was chosen meanwhile, or the position was asked for again.
            guard my == self.mineRound, self.fromMine else { return }
            self.locating = false
            if case .found(let loc) = outcome {
                self.origin = TripPlace(name: String(localized: "My location"), lat: loc.coordinate.latitude,
                                        lon: loc.coordinate.longitude, mine: true)
            } else if self.origin?.mine != true {
                self.fromMine = false
                if case .denied = outcome {
                    self.message = String(localized: "Location is off for Ocean Live. Search for the start instead.")
                } else {
                    self.message = String(localized: "Couldn't get your location. Search for the start instead.")
                }
                return
            }
            // Without a newer position the one from before still does.
            self.mineAt = Date()
            if let then { then() } else { self.routeChanged() }
        }
    }

    func chooseOther() {
        stopLocating()
        fromMine = false
        if origin?.mine == true {
            origin = nil
            clearResult()
        }
    }

    /// A tap on the map: a stop opens nothing (use the list); a charger is added, or used for the stop being swapped.
    func mapPick(_ key: String) {
        guard let c = chargers.first(where: { TripPlan.keyOf($0) == key }), TripPlan.stopNumber(stops, c) == 0 else { return }
        stopsChanged(swapIndex >= 0 ? TripPlan.swapStop(stops, swapIndex, c) : TripPlan.addStop(stops, c))
    }

    /// `note`: a message to keep on screen while the trip is planned again.
    func openSaved(_ t: SavedTrip, note: String? = nil) {
        clearResult()
        stopLocating()
        tripRound += 1
        sent = t
        sentAt = Date()
        fromMine = t.origin == nil
        origin = t.origin
        destination = t.destination
        profile = t.profile
        startSoc = t.startSocPct ?? TripPlan.defaultStartSoc
        reserve = t.reservePct ?? TripPlan.defaultReserve
        stops = t.stops
        custom = true
        let replan: () -> Void = { [weak self] in
            self?.plan(withStops: true, includeChargers: true)
            if let note { self?.message = note }
        }
        if t.origin == nil { chooseMine(then: replan) } else { replan() }
        if let note { message = note }
    }

    func send() {
        guard let to = destination, let r = result else { return }
        // a long trip's suggestion can have more stops than a trip holds: never send only the first ones
        if stops.count > TripPlan.maxStops {
            message = Self.refusedText(.tooMany)
            return
        }
        let trip = TripPlan.buildTrip(origin: origin, destination: to, profileUsed: r.profileUsed, stops: stops,
                                      startSoc: startSoc, reserve: reserve, plannedKm: r.routeKm, plannedMin: r.routeMin)
        let editing = sent
        let round = tripRound
        sending = true
        message = nil
        let api = self.api
        Task {
            let res: TripResult<SavedTrip>
            if let editing {
                res = await api.update(editing.id, ifMatch: editing.etag, trip: trip)
            } else {
                res = await api.send(trip)
            }
            self.sending = false
            // The owner went on to another trip while this one was sent: it only belongs in the recent list.
            let current = round == self.tripRound
            switch res {
            case .ok(let t, _):
                if current {
                    self.sent = t
                    self.sentAt = Date()
                }
                await self.loadRecent()
            case .failed(let e, let body):
                self.failed(e)
                if current, let copy = TripAPI.conflictCopy(body) { self.openSaved(copy, note: Self.errorText(e)) }
            case .notModified: break
            }
        }
    }

    func dismissSent() {
        guard let t = sent else { return }
        let api = self.api
        Task {
            switch await api.dismiss(t.id, ifMatch: t.etag) {
            case .ok(let next, _):
                if self.sent?.id == t.id { self.sent = next }
                await self.loadRecent()
            case .failed(let e, let body):
                self.failed(e)
                if self.sent?.id == t.id, let copy = TripAPI.conflictCopy(body) { self.sent = copy }
            case .notModified: break
            }
        }
    }

    func delete(_ t: SavedTrip) {
        let api = self.api
        Task {
            switch await api.delete(t.id, ifMatch: t.etag) {
            case .ok:
                if self.sent?.id == t.id { self.sent = nil }
                self.recent.removeAll { $0.id == t.id }
            case .failed(let e, _):
                self.failed(e)
                await self.loadRecent()
            case .notModified: break
            }
        }
    }

    /// The sent trip while it can still change by itself, with when it was sent (a new send restarts the watch).
    var watchKey: String? {
        guard let s = sent, !s.status.settled else { return nil }
        return "\(s.id)@\(sentAt.timeIntervalSince1970)"
    }

    /// Live status of the sent trip: every 5 s while the page is open, until it settles (or 20 minutes). Less often
    /// while the server can't be reached or has had enough.
    func watch() async {
        guard let id = sent?.id else { return }
        var wait = 5.0
        while Date().timeIntervalSince(sentAt) < 20 * 60 {
            try? await Task.sleep(for: .seconds(wait))
            if Task.isCancelled { return }
            if UIApplication.shared.applicationState != .active { continue }
            guard let cur = sent, cur.id == id else { return }
            let answer = await api.get(id, ifNoneMatch: cur.etag)
            // Sent again, or another trip, since the question.
            guard sent == cur else { continue }
            switch answer {
            case .ok(let t, _):
                wait = 5
                recent = recent.map { $0.id == id ? t : $0 }
                if !t.sameContent(as: cur) {
                    // Edited somewhere else: a change sent from here must not undo that unseen.
                    openSaved(t, note: String(localized: "This trip was changed somewhere else. The latest copy is loaded."))
                    return
                }
                sent = t
                if t.status.settled { return }
            case .failed(let e, _):
                switch e.kind {
                case .gone:
                    sent = nil
                    return
                case .signIn, .notEnabled:
                    failed(e)
                    return
                default: wait = Swift.min(wait * 2, 60)
                }
            case .notModified: wait = 5
            }
        }
    }
}

// MARK: The way in

/// The way into "Plan a trip" (Driftwood page and Trips tab): pick the route and chargers on the phone,
/// Driftwood starts it. Shown only in builds with the Ocean Live account server.
struct PlanTripCard: View {
    @EnvironmentObject var car: Car
    @State private var open = false

    var body: some View {
        if Accounts.required {
            Button { open = true } label: {
                CardBox {
                    HStack(spacing: 14) {
                        Image(systemName: "map").font(.ds(size: 26)).foregroundStyle(Theme.aqua).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(String(localized: "Plan a trip for your car"))
                                .font(.ds(size: 17, weight: .bold)).foregroundStyle(Theme.text)
                            Text(String(localized: "Pick the route and chargers here. Driftwood starts it by itself as soon as the car is on."))
                                .font(.ds(size: 14)).foregroundStyle(Theme.dim)
                                .multilineTextAlignment(.leading)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").foregroundStyle(Theme.aqua).accessibilityHidden(true)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .padding(.top, 12)
            .fullScreenCover(isPresented: $open) {
                TripPlanView(onBack: { open = false })
                    .environmentObject(car)
                    .font(.custom(BrandFont.nunito, size: 17, relativeTo: .body))
            }
        }
    }
}

// MARK: The page

struct TripPlanView: View {
    let onBack: () -> Void
    @EnvironmentObject var car: Car
    @StateObject private var p = TripPlanModel.shared
    @StateObject private var accounts = Accounts.shared

    var body: some View {
        let settings = car.settings
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Button(action: onBack) {
                    Label(String(localized: "Back"), systemImage: "chevron.left").foregroundStyle(Theme.aqua)
                }
                .frame(minHeight: 44)
                Text(String(localized: "Plan a trip"))
                    .font(.custom(BrandFont.soraBold, fixedSize: 28)).foregroundStyle(Theme.text)
                    .accessibilityAddTraits(.isHeader)
                Text(String(localized: "Pick the route and chargers here. Driftwood starts it by itself as soon as the car is on."))
                    .font(.ds(size: 14)).foregroundStyle(Theme.dim).padding(.top, 4)
                    .fixedSize(horizontal: false, vertical: true)

                SectionTitle(String(localized: "New trip"))
                whereTo

                if let message = p.message {
                    Text(message).font(.ds(size: 14)).foregroundStyle(Theme.warn)
                        .padding(.top, 10).padding(.leading, 4)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if p.planning || p.locating {
                    HStack(spacing: 10) {
                        ProgressView().tint(Theme.aqua)
                        Text(p.locating ? String(localized: "Getting your location…")
                             : p.custom ? String(localized: "Working out the route through your stops…")
                                      : String(localized: "Finding the route and chargers. This can take up to a minute…"))
                            .font(.ds(size: 14)).foregroundStyle(Theme.dim)
                    }
                    .padding(.top, 14).padding(.leading, 4)
                }

                if let r = p.result {
                    summary(r, settings)
                    TripMapView(points: p.line, origin: p.origin,
                                destination: p.destination, stops: p.stops, chargers: p.chargers) { p.mapPick($0) }
                        .id(r.polyline)
                        .frame(height: 280)
                        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                        .padding(.top, 10)
                    Text(String(localized: "Tap a charger dot to add it, or to use it for the stop you're swapping."))
                        .font(.ds(size: 13)).foregroundStyle(Theme.dim).padding(.top, 4).padding(.leading, 4)
                    stopsList(settings)
                    chargersList(settings)
                    sendCard(canSend: true)
                } else if p.sent != nil {
                    sendCard(canSend: false)
                }

                recentTrips(settings)
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 24)
            .readableColumn()
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.background.ignoresSafeArea())
        .onAppear { p.checkOwner(accounts.account?.id ?? accounts.token) }
        .task(id: accounts.token) {
            p.checkOwner(accounts.account?.id ?? accounts.token)
            if accounts.token != nil { await p.loadRecent() }
        }
        .task(id: p.watchKey) {
            if p.watchKey != nil { await p.watch() }
        }
    }

    // MARK: Where to

    private var whereTo: some View {
        CardBox {
            Text(String(localized: "From")).font(.ds(size: 13, weight: .bold)).foregroundStyle(Theme.dim)
            HStack(spacing: 8) {
                PlanChip(text: String(localized: "My location"), selected: p.fromMine) {
                    p.startNew()
                    p.chooseMine()
                }
                PlanChip(text: String(localized: "Somewhere else"), selected: !p.fromMine) { p.chooseOther() }
            }
            .padding(.top, 6)
            if p.fromMine {
                if p.origin?.mine == true {
                    Text(String(localized: "Starting from where your phone is now."))
                        .font(.ds(size: 13)).foregroundStyle(Theme.dim).padding(.top, 4)
                }
            } else {
                PlaceSearch(model: p, near: p.destination, picked: p.origin?.mine == true ? nil : p.origin) { place in
                    p.origin = place
                    p.startNew()
                    p.routeChanged()
                }
                .padding(.top, 6)
            }

            Text(String(localized: "To")).font(.ds(size: 13, weight: .bold)).foregroundStyle(Theme.dim).padding(.top, 14)
            PlaceSearch(model: p, near: p.origin, picked: p.destination) { place in
                p.destination = place
                p.startNew()
                p.routeChanged()
            }
            .padding(.top, 6)

            HStack(spacing: 8) {
                PlanChip(text: String(localized: "Fastest"), selected: p.profile == .fastest) {
                    if p.profile != .fastest {
                        p.profile = .fastest
                        p.routeChanged()
                    }
                }
                PlanChip(text: String(localized: "Eco"), selected: p.profile == .eco) {
                    if p.profile != .eco {
                        p.profile = .eco
                        p.routeChanged()
                    }
                }
            }
            .padding(.top, 14)

            let startPct = "\(p.startSoc)%"
            PercentSlider(label: String(localized: "Battery at start: \(startPct)"), value: p.startSoc, range: 5...100,
                          onChange: { p.startSoc = $0 }) { p.batteryChanged() }
            let reservePct = "\(p.reserve)%"
            PercentSlider(label: String(localized: "Arrive with at least \(reservePct)"), value: p.reserve, range: 5...40,
                          onChange: { p.reserve = $0 }) { p.batteryChanged() }

            GradientButton(title: String(localized: "Find route and chargers"),
                           enabled: (p.origin != nil || p.fromMine) && p.destination != nil && !p.planning && !p.locating) {
                p.plan(withStops: false)
            }
            .padding(.top, 12)
        }
    }

    // MARK: Summary

    private func summary(_ r: TripSuggestion, _ settings: Settings) -> some View {
        Group {
            SectionTitle(String(localized: "Route"))
            CardBox(glow: r.feasible ? nil : Theme.warn) {
                let drive = Format.duration(Int64(TripPlan.roundInt(r.routeMin)))
                let dist = Format.distance(r.routeKm, settings) ?? ""
                Text(String(localized: "\(drive) driving · \(dist)"))
                    .font(.ds(size: 18, weight: .bold)).foregroundStyle(Theme.text)
                if let m = r.estChargeMin, m > 0 {
                    let charge = Format.duration(Int64(m))
                    Text(String(localized: "Charging about \(charge)")).font(.ds(size: 14)).foregroundStyle(Theme.dim).padding(.top, 4)
                }
                if let m = r.estTotalMin {
                    let total = Format.duration(Int64(m))
                    Text(String(localized: "About \(total) in all")).font(.ds(size: 14)).foregroundStyle(Theme.dim).padding(.top, 2)
                }
                if let a = r.estArrivalPct {
                    let pct = "\(a)%"
                    Text(String(localized: "Arrive with about \(pct)")).font(.ds(size: 14))
                        .foregroundStyle(r.feasible ? Theme.dim : Theme.warn).padding(.top, 2)
                }
                Text(r.profileUsed == .eco ? String(localized: "Eco route") : String(localized: "Fastest route"))
                    .font(.ds(size: 14)).foregroundStyle(Theme.dim).padding(.top, 2)
                if !r.feasible {
                    Text(String(localized: "This plan doesn't have enough charging. See the notes below."))
                        .font(.ds(size: 14)).foregroundStyle(Theme.warn).padding(.top, 6)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !r.notes.isEmpty {
                    Divider().overlay(Theme.edge).padding(.vertical, 8)
                    ForEach(Array(r.notes.enumerated()), id: \.offset) { _, note in
                        Text(verbatim: "• " + note).font(.ds(size: 13)).foregroundStyle(Theme.dim).padding(.top, 2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    // MARK: Stops

    private func stopsList(_ settings: Settings) -> some View {
        Group {
            SectionTitle(String(localized: "Charging stops"))
            CardBox {
                if p.stops.isEmpty {
                    Text(String(localized: "No charging stops needed.")).font(.ds(size: 14)).foregroundStyle(Theme.dim)
                }
                ForEach(Array(p.stops.enumerated()), id: \.offset) { i, s in
                    if i > 0 { Divider().overlay(Theme.edge).padding(.vertical, 8) }
                    HStack(alignment: .center, spacing: 10) {
                        StopNumber(n: i + 1, color: Theme.coral)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(s.name).font(.ds(size: 15, weight: .semibold)).foregroundStyle(Theme.text)
                            let detail = stopDetail(s, settings)
                            if !detail.isEmpty { Text(detail).font(.ds(size: 13)).foregroundStyle(Theme.dim) }
                            if let est = stopEstimate(s) { Text(est).font(.ds(size: 13)).foregroundStyle(Theme.aqua) }
                        }
                        Spacer(minLength: 0)
                    }
                    HStack(spacing: 8) {
                        GhostButton(title: p.swapIndex == i ? String(localized: "Swapping…") : String(localized: "Swap")) {
                            p.swapIndex = p.swapIndex == i ? -1 : i
                        }
                        GhostButton(title: String(localized: "Remove"), color: Theme.dim) {
                            p.stopsChanged(TripPlan.removeStop(p.stops, i))
                        }
                    }
                    .padding(.top, 6)
                }
                Text(String(localized: "Driftwood works out how far to charge at each stop."))
                    .font(.ds(size: 13)).foregroundStyle(Theme.dim).padding(.top, 10)
                    .fixedSize(horizontal: false, vertical: true)
                if p.custom {
                    GhostButton(title: String(localized: "Suggest again")) { p.plan(withStops: false) }
                        .padding(.top, 8)
                }
            }
        }
    }

    private func stopDetail(_ s: TripStop, _ settings: Settings) -> String {
        var parts: [String] = []
        if let km = s.kmFromStart {
            let d = Format.distance(km, settings) ?? ""
            parts.append(String(localized: "\(d) from start"))
        }
        if let kw = s.kw { parts.append("\(TripPlan.roundInt(kw)) kW") }
        return parts.joined(separator: " · ")
    }

    private func stopEstimate(_ s: TripStop) -> String? {
        guard let arrive = s.estArrivePct else { return nil }
        let pct = "\(arrive)%"
        if let m = s.estChargeMin, m > 0 {
            let charge = Format.duration(Int64(m))
            return String(localized: "Arrive about \(pct), charge about \(charge)")
        }
        return String(localized: "Arrive about \(pct)")
    }

    // MARK: Chargers

    private func chargersList(_ settings: Settings) -> some View {
        Group {
            SectionTitle(String(localized: "Chargers along the route"))
            if p.swapIndex >= 0 && p.swapIndex < p.stops.count {
                let swapping = p.stops[p.swapIndex]
                let n = p.swapIndex + 1
                CardBox(glow: Theme.aqua) {
                    Text(String(localized: "Pick a charger to use instead of stop \(n) (\(swapping.name))."))
                        .font(.ds(size: 14)).foregroundStyle(Theme.text)
                        .fixedSize(horizontal: false, vertical: true)
                    GhostButton(title: String(localized: "Cancel"), color: Theme.dim) { p.swapIndex = -1 }
                        .padding(.top, 8)
                }
                .padding(.bottom, 10)
            }
            CardBox {
                Toggle(isOn: $p.fastOnly) {
                    Text(String(localized: "Only fast chargers")).font(.ds(size: 14)).foregroundStyle(Theme.text)
                }
                .tint(Theme.aqua)
                let rows = TripPlan.chargerRows(p.chargers, p.stops, fastOnly: p.fastOnly)
                if rows.isEmpty {
                    Text(p.chargers.isEmpty ? String(localized: "No chargers listed along this route.")
                                            : String(localized: "No fast chargers listed. Turn off \"Only fast chargers\" to see all."))
                        .font(.ds(size: 14)).foregroundStyle(Theme.dim).padding(.top, 6)
                        .fixedSize(horizontal: false, vertical: true)
                }
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    Divider().overlay(Theme.edge).padding(.vertical, 8)
                    chargerRow(row.charger, stop: row.stop, settings)
                }
            }
        }
    }

    private func chargerRow(_ c: AlongCharger, stop: Int, _ settings: Settings) -> some View {
        HStack(alignment: .center, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(c.name).font(.ds(size: 15, weight: .semibold)).foregroundStyle(c.usable ? Theme.text : Theme.dim)
                if let op = c.operatorName, op != c.name {
                    Text(op).font(.ds(size: 13)).foregroundStyle(Theme.dim)
                }
                let detail = chargerDetail(c, settings)
                if !detail.isEmpty { Text(detail).font(.ds(size: 13)).foregroundStyle(Theme.dim) }
                if !c.usable {
                    Text(String(localized: "Slow or power unknown")).font(.ds(size: 13)).foregroundStyle(Theme.dim)
                }
            }
            Spacer(minLength: 4)
            if stop > 0 {
                VStack(alignment: .trailing, spacing: 0) {
                    Text(String(localized: "Stop \(stop)")).font(.ds(size: 13, weight: .bold)).foregroundStyle(Theme.coral)
                    SmallAction(title: String(localized: "Remove"), color: Theme.dim) {
                        p.stopsChanged(TripPlan.removeStop(p.stops, stop - 1))
                    }
                }
            } else if p.swapIndex >= 0 {
                SmallAction(title: String(localized: "Use instead"), color: Theme.aqua) {
                    p.stopsChanged(TripPlan.swapStop(p.stops, p.swapIndex, c))
                }
            } else {
                SmallAction(title: String(localized: "Add stop"), color: p.stops.count >= TripPlan.maxStops ? Theme.dim : Theme.aqua) {
                    p.stopsChanged(TripPlan.addStop(p.stops, c))
                }
            }
        }
    }

    private func chargerDetail(_ c: AlongCharger, _ settings: Settings) -> String {
        var parts: [String] = []
        if let km = c.kmFromStart {
            let d = Format.distance(km, settings) ?? ""
            parts.append(String(localized: "\(d) from start"))
        }
        if let off = c.offRouteKm, off >= 0.1 {
            let d = Format.distance(off, settings, decimals: 1) ?? ""
            parts.append(String(localized: "\(d) off route"))
        }
        if let kw = c.kw { parts.append("\(TripPlan.roundInt(kw)) kW") }
        return parts.joined(separator: " · ")
    }

    // MARK: Send

    private func sendCard(canSend: Bool) -> some View {
        Group {
            SectionTitle(String(localized: "Send to car"))
            CardBox {
                if canSend {
                    GradientButton(title: p.sending ? String(localized: "Sending…")
                                       : p.sent != nil ? String(localized: "Send changes to car") : String(localized: "Send to car"),
                                   enabled: !p.sending && !p.planning && !p.locating && p.destination != nil) {
                        p.send()
                    }
                }
                if let sent = p.sent {
                    Text(sent.name).font(.ds(size: 15, weight: .semibold)).foregroundStyle(Theme.text)
                        .padding(.top, canSend ? 10 : 0)
                    HStack(spacing: 8) {
                        if !sent.status.settled { ProgressView().tint(Theme.aqua).controlSize(.small) }
                        Text(TripPlanModel.statusText(sent.status)).font(.ds(size: 14))
                            .foregroundStyle(sent.status == .started ? Theme.good : Theme.dim)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.top, 4)
                    if sent.status.canDismiss {
                        GhostButton(title: String(localized: "Don't start it"), color: Theme.dim) { p.dismissSent() }
                            .padding(.top, 8)
                    } else if sent.status.stopOnCar {
                        Text(String(localized: "To stop it, stop it on the car.")).font(.ds(size: 13)).foregroundStyle(Theme.dim)
                            .padding(.top, 6)
                    }
                } else {
                    Text(String(localized: "Your car starts the trip by itself as soon as it's on. You can undo it on the car."))
                        .font(.ds(size: 13)).foregroundStyle(Theme.dim).padding(.top, 8)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    // MARK: Recent trips

    private func recentTrips(_ settings: Settings) -> some View {
        Group {
            SectionTitle(String(localized: "Recent trips"))
            CardBox {
                if p.recent.isEmpty {
                    Text(String(localized: "No trips sent yet.")).font(.ds(size: 14)).foregroundStyle(Theme.dim)
                }
                ForEach(Array(p.recent.enumerated()), id: \.element.id) { i, t in
                    if i > 0 { Divider().overlay(Theme.edge).padding(.vertical, 8) }
                    Text(t.name).font(.ds(size: 15, weight: .semibold)).foregroundStyle(Theme.text)
                    Text(recentMeta(t, settings)).font(.ds(size: 13)).foregroundStyle(Theme.dim)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 8) {
                        GhostButton(title: String(localized: "Open")) { p.openSaved(t) }
                        GhostButton(title: String(localized: "Delete"), color: Theme.dim) { p.delete(t) }
                    }
                    .padding(.top, 6)
                }
            }
        }
    }

    private func recentMeta(_ t: SavedTrip, _ settings: Settings) -> String {
        let now = Date()
        let updated = Swift.min(Format.date(t.updated), now)
        var parts = [TripPlanModel.statusWord(t.status), updated.formatted(.relative(presentation: .named)),
                     String(localized: "\(t.stops.count) charging stops")]
        if let km = t.plannedKm, let d = Format.distance(km, settings) { parts.append(d) }
        if let m = t.plannedMin { parts.append(Format.duration(Int64(TripPlan.roundInt(m)))) }
        return parts.joined(separator: " · ")
    }
}

// MARK: Pieces

/// Search for a place: only when asked (Search or the keyboard's search key), never while typing (the
/// geocoder's fair-use rule).
private struct PlaceSearch: View {
    @ObservedObject var model: TripPlanModel
    let near: TripPlace?
    let picked: TripPlace?
    let onPick: (TripPlace) -> Void
    @State private var text = ""
    @State private var results: [(place: TripPlace, detail: String?)]?
    @State private var busy = false
    @State private var note: String?
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                TextField(String(localized: "Place or address"), text: $text)
                    .focused($focused)
                    .submitLabel(.search)
                    .onSubmit { search() }
                    .autocorrectionDisabled()
                    .foregroundStyle(Theme.text)
                    .padding(12)
                    .background(Theme.bg, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.edge, lineWidth: 1))
                Button { search() } label: {
                    Group {
                        if busy {
                            ProgressView().tint(Theme.aqua)
                        } else {
                            Text(String(localized: "Search")).font(.ds(size: 15, weight: .bold)).foregroundStyle(Theme.aqua)
                        }
                    }
                    .frame(minWidth: 64, minHeight: 44)
                }
                .disabled(busy)
            }
            if let note {
                Text(note).font(.ds(size: 13)).foregroundStyle(Theme.dim).padding(.top, 4)
            }
            if let results {
                ForEach(Array(results.enumerated()), id: \.offset) { _, r in
                    Button {
                        self.results = nil
                        text = r.place.name
                        focused = false
                        onPick(r.place)
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(r.place.name).font(.ds(size: 15, weight: .semibold)).foregroundStyle(Theme.text)
                            if let d = r.detail { Text(d).font(.ds(size: 13)).foregroundStyle(Theme.dim) }
                        }
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    .padding(.top, 4)
                }
            }
        }
        .onAppear { text = picked?.name ?? "" }
        .onChange(of: picked) { _, next in text = next?.name ?? "" }
        .onChange(of: text) { _, v in
            if v.count > 200 { text = String(v.prefix(200)) }
        }
    }

    private func search() {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2 else {
            note = String(localized: "Type at least 2 letters.")
            return
        }
        busy = true
        note = nil
        Task {
            let r = await model.search(q, near: near)
            busy = false
            if case .ok(let list, _) = r {
                results = list
                if list.isEmpty { note = String(localized: "Nothing found. Try another name or a full address.") }
            }
        }
    }
}

private struct PercentSlider: View {
    let label: String
    let value: Int
    let range: ClosedRange<Int>
    let onChange: (Int) -> Void
    let onDone: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.ds(size: 14)).foregroundStyle(Theme.text)
            Slider(value: Binding(get: { Double(value) }, set: { onChange(Int($0.rounded())) }),
                   in: Double(range.lowerBound)...Double(range.upperBound), step: 1,
                   onEditingChanged: { editing in if !editing { onDone() } })
                .tint(Theme.aqua)
                .accessibilityLabel(Text(label))
                .accessibilityAdjustableAction { direction in
                    let step: Int
                    switch direction {
                    case .increment: step = 1
                    case .decrement: step = -1
                    @unknown default: step = 0
                    }
                    let next = Swift.min(Swift.max(value + step, range.lowerBound), range.upperBound)
                    guard next != value else { return }
                    onChange(next)
                    onDone()
                }
        }
        .padding(.top, 10)
    }
}

private struct PlanChip: View {
    let text: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(text)
                .font(.ds(size: 13, weight: .semibold))
                .foregroundStyle(selected ? Theme.aqua : Theme.dim)
                .padding(.horizontal, 16).padding(.vertical, 8)
                .background(selected ? Theme.aqua.opacity(0.18) : Color.clear, in: Capsule())
                .background(Theme.card, in: Capsule())
                .overlay(Capsule().stroke(selected ? Theme.aqua : Theme.edge, lineWidth: 1))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct StopNumber: View {
    let n: Int
    let color: Color

    var body: some View {
        Text(verbatim: "\(n)")
            .font(.ds(size: 14, weight: .bold))
            .foregroundStyle(Color.white)
            .frame(width: 28, height: 28)
            .background(color, in: Circle())
    }
}

private struct SmallAction: View {
    let title: String
    let color: Color
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title).font(.ds(size: 14, weight: .bold)).foregroundStyle(color)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
    }
}

// MARK: Map

/// The trip on a map: the route line, start and end, numbered stops (Coral) and the chargers along the route
/// (Lagoon dots; grey when slow or the power isn't listed). Tapping a charger dot calls `onPick` with its key
/// (`TripPlan.keyOf`). Apple's map (MapKit), no key needed.
private struct TripMapView: View {
    let points: [TripPoint]
    let origin: TripPlace?
    let destination: TripPlace?
    let stops: [TripStop]
    let chargers: [AlongCharger]
    let onPick: (String) -> Void

    private enum Kind { case start, end, stop(Int), charger(usable: Bool) }

    private struct Dot: Identifiable {
        let id: String
        let title: String
        let coordinate: CLLocationCoordinate2D
        let kind: Kind
    }

    private var dots: [Dot] {
        var out: [Dot] = []
        let stopKeys = Set(stops.map { TripPlan.keyOf($0) })
        var seen = Set<String>()
        for c in chargers {
            let key = TripPlan.keyOf(c)
            if stopKeys.contains(key) || !seen.insert(key).inserted { continue }
            out.append(Dot(id: "c:" + key, title: c.name,
                           coordinate: CLLocationCoordinate2D(latitude: c.lat, longitude: c.lon), kind: .charger(usable: c.usable)))
        }
        if let o = origin {
            out.append(Dot(id: "start", title: o.name, coordinate: CLLocationCoordinate2D(latitude: o.lat, longitude: o.lon), kind: .start))
        }
        if let d = destination {
            out.append(Dot(id: "end", title: d.name, coordinate: CLLocationCoordinate2D(latitude: d.lat, longitude: d.lon), kind: .end))
        }
        for (i, s) in stops.enumerated() {
            out.append(Dot(id: "s:\(i):" + TripPlan.keyOf(s), title: s.name,
                           coordinate: CLLocationCoordinate2D(latitude: s.lat, longitude: s.lon), kind: .stop(i + 1)))
        }
        return out
    }

    var body: some View {
        let line = points.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) }
        Map(initialPosition: .automatic) {
            if line.count >= 2 {
                MapPolyline(coordinates: line)
                    .stroke(Theme.primary, lineWidth: 5)
            }
            ForEach(dots) { d in
                Annotation(d.title, coordinate: d.coordinate) {
                    dotView(d)
                }
                .annotationTitles(.hidden)
            }
        }
    }

    @ViewBuilder private func dotView(_ d: Dot) -> some View {
        switch d.kind {
        case .charger(let usable):
            Button { onPick(String(d.id.dropFirst(2))) } label: {
                Circle().fill(usable ? Theme.lagoon : Theme.dim)
                    .frame(width: 14, height: 14)
                    .overlay(Circle().stroke(Theme.shell, lineWidth: 2))
                    .frame(width: 32, height: 32)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(d.title))
        case .stop(let n):
            StopNumber(n: n, color: Theme.coral)
                .overlay(Circle().stroke(Theme.shell, lineWidth: 2))
                .accessibilityLabel(Text(d.title))
        case .start:
            Circle().fill(Theme.good).frame(width: 18, height: 18)
                .overlay(Circle().stroke(Theme.shell, lineWidth: 3))
                .accessibilityLabel(Text(d.title))
        case .end:
            Image(systemName: UIImage(systemName: "flag.checkered.circle.fill") != nil ? "flag.checkered.circle.fill" : "flag.checkered")
                .font(.system(size: 26))
                .foregroundStyle(Theme.shell, Theme.deepSea)
                .accessibilityLabel(Text(d.title))
        }
    }
}
