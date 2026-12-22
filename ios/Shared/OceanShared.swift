#if os(iOS)
import ActivityKit
#endif
import Foundation
import SwiftUI

// Compiled into the app, the widget extension and the Apple Watch app.

enum OceanShared {
    /// App Group both targets can read and write.
    static let appGroup = "group.com.justice.OceanABRP"
    /// Kind of the home-screen widget, used to reload its timeline.
    static let widgetKind = "OceanLiveStatus"

    static var defaults: UserDefaults? { UserDefaults(suiteName: appGroup) }

    /// Making a formatter is slow and every screen formats dozens of numbers with each reading, so they are kept.
    /// They are never changed after this, so any thread may use them.
    private static let formatters = (0...3).map { formatter($0) }

    private static func formatter(_ decimals: Int) -> NumberFormatter {
        let f = NumberFormatter()
        f.locale = .autoupdatingCurrent
        f.minimumFractionDigits = decimals
        f.maximumFractionDigits = decimals
        f.usesGroupingSeparator = false
        return f
    }

    static func number(_ value: Double, _ decimals: Int) -> String {
        let f = formatters.indices.contains(decimals) ? formatters[decimals] : formatter(decimals)
        return f.string(from: NSNumber(value: value)) ?? String(format: "%.\(decimals)f", value)
    }

    /// "14:05", with the date when it wasn't today: a time alone reads as today.
    static func time(_ date: Date, now: Date = Date(), calendar: Calendar = .current) -> String {
        calendar.isDate(date, inSameDayAs: now)
            ? date.formatted(date: .omitted, time: .shortened)
            : date.formatted(.dateTime.month(.abbreviated).day().hour().minute())
    }

    static func percent(_ soc: Double?) -> String {
        soc.map { "\(Int($0.rounded()))%" } ?? "—"
    }

    static func power(_ kw: Double?) -> String {
        kw.map { number(abs($0), 1) + " kW" } ?? "— kW"
    }

    static func volts(_ v: Double?) -> String {
        v.map { number($0, 1) + " V" } ?? "—"
    }

    /// Same wording as the app: "45 min", "1 h 5 min".
    static func duration(_ minutes: Int) -> String {
        minutes < 60 ? "\(minutes) min" : "\(minutes / 60) h \(minutes % 60) min"
    }

    /// "To 80%", the label for the time left to the charge target.
    static func toTarget(_ percent: Int) -> String {
        let target = "\(percent)%"
        return String(localized: "To \(target)")
    }
}

/// The latest reading, written by the app to the App Group for the home-screen widget.
struct WidgetData: Codable, Equatable {
    var soc: Double?
    var rangeText: String?
    var aux12v: Double?
    /// Plain words: "Charging", "Parked", "Not connected", ...
    var status: String
    var charging: Bool
    var live: Bool
    var updatedAt: Date

    static let key = "widgetData"
    /// After this long without news the app isn't reading any more, whatever it last saved. Longer than the quarter
    /// of an hour between two reloads while the app reads in the background (Glance.reloadsWidget).
    static let freshFor: TimeInterval = 20 * 60

    /// What to show at `now`: an old reading doesn't say the car is still connected or charging.
    func shown(at now: Date) -> WidgetData {
        guard live || charging, now.timeIntervalSince(updatedAt) >= Self.freshFor else { return self }
        var old = self
        old.live = false
        old.charging = false
        old.status = String(localized: "Not updating")
        return old
    }

    static func load(_ defaults: UserDefaults? = OceanShared.defaults) -> WidgetData? {
        guard let data = defaults?.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(WidgetData.self, from: data)
    }

    func save(_ defaults: UserDefaults? = OceanShared.defaults) {
        guard let data = try? JSONEncoder().encode(self) else { return }
        defaults?.set(data, forKey: Self.key)
    }
}

#if os(iOS)
/// The charging Live Activity (lock screen, Dynamic Island, Apple Watch and CarPlay).
struct ChargeActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var soc: Double?
        var rangeText: String?
        var powerKw: Double?
        var minutesToTarget: Int?
        var targetPercent: Int
        var charging: Bool
        var fast: Bool
        var updatedAt: Date

        var title: String {
            if !charging { return String(localized: "Charge finished") }
            return fast ? String(localized: "DC fast charging") : String(localized: "Charging")
        }

        /// "≈ 35 min", "Reached", or "—" when it can't be worked out.
        var toTargetText: String {
            if let soc, soc >= Double(targetPercent) { return String(localized: "Reached") }
            return minutesToTarget.map { "≈ " + OceanShared.duration($0) } ?? "—"
        }

        /// "To 80%"
        var toTargetLabel: String { OceanShared.toTarget(targetPercent) }
    }

    var carName: String
    var adapterName: String?
}
#endif

/// Driftwood night palette (brand/driftwood.md): the dark grounds of the watch app, the widgets, the
/// charging Live Activity and CarPlay. Same values as the app's Theme in dark mode. The names are the
/// old ones so every caller keeps working: aqua is Sea foam, cyan the sky blue, violet Sand.
enum OceanPalette {
    static let bg = rgb(0x062A3A)
    static let bgTop = rgb(0x0B4F6C)
    static let card = rgb(0x0D3B4F)
    static let track = rgb(0x145068)
    static let dim = rgb(0xA9CDD2)
    static let text = rgb(0xEAF6F5)
    static let aqua = rgb(0x7FD6CB)
    static let cyan = rgb(0x8FD6EE)
    static let violet = rgb(0xF3DCB0)
    static let good = rgb(0x6FDCA8)
    static let warn = rgb(0xFFC861)
    static let bad = rgb(0xFF7A59)

    static let background = LinearGradient(colors: [bgTop, bg, bg], startPoint: .top, endPoint: .bottom)

    /// Same colours as the app's charge ring.
    static func ringColors(soc: Double?, charging: Bool) -> [Color] {
        if charging { return [good, aqua, good] }
        if let soc, soc < 20 { return [bad, warn, bad] }
        return [aqua, cyan, aqua]
    }

    static func rgb(_ hex: UInt32, opacity: Double = 1) -> Color {
        Color(.sRGB,
              red: Double((hex >> 16) & 0xFF) / 255,
              green: Double((hex >> 8) & 0xFF) / 255,
              blue: Double(hex & 0xFF) / 255,
              opacity: opacity)
    }
}
