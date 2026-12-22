import SwiftUI
import UIKit

extension Color {
    init(hex: UInt32, opacity: Double = 1) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255,
                  opacity: opacity)
    }
}

/// Driftwood palette (brand/driftwood.md). Day: Shell and white grounds with Ink text; night (dark mode):
/// the brand's night ground, cards and text. Every token resolves for the current appearance, so a
/// screen written once reads well in both. Text colours keep at least 4.5:1 on their grounds.
/// The old token names stay (aqua, cyan, violet) so every screen keeps compiling; their roles are:
/// aqua = the main accent (Lagoon, darkened for text), cyan = second accent, violet = Driftwood brown.
enum Theme {
    /// A colour with a day value and a night value.
    static func dyn(_ day: UInt32, _ night: UInt32) -> Color { Color(uiDyn(day, night)) }

    static func uiDyn(_ day: UInt32, _ night: UInt32) -> UIColor {
        UIColor { $0.userInterfaceStyle == .dark ? ui(night) : ui(day) }
    }

    static func ui(_ hex: UInt32, alpha: CGFloat = 1) -> UIColor {
        UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
    }

    // Brand colours, the same day and night.
    static let deepSea = Color(hex: 0x0B4F6C)
    static let lagoon = Color(hex: 0x2C8FA6)
    static let seaFoam = Color(hex: 0x7FD6CB)
    static let sunshine = Color(hex: 0xFFC861)
    static let coral = Color(hex: 0xFF7A59)
    static let sand = Color(hex: 0xF3DCB0)
    static let shell = Color(hex: 0xFBF4E6)

    /// Page ground: Shell by day, the night ground in dark mode.
    static let bg = dyn(0xFBF4E6, 0x062A3A)
    static let bgTop = bg
    static let uiBg = uiDyn(0xFBF4E6, 0x062A3A)
    /// Cards: white by day.
    static let card = dyn(0xFFFFFF, 0x0D3B4F)
    static let uiCard = uiDyn(0xFFFFFF, 0x0D3B4F)
    static let edge = dyn(0xEAD9B8, 0x145068)
    static let uiEdge = uiDyn(0xEAD9B8, 0x145068)
    /// Empty part of rings and bars, chips.
    static let track = dyn(0xEFE3CB, 0x145068)
    /// Body text (Ink) and secondary text (Muted ink).
    static let text = dyn(0x0E2A36, 0xEAF6F5)
    static let dim = dyn(0x4B6B77, 0xA9CDD2)
    static let uiDim = uiDyn(0x4B6B77, 0xA9CDD2)
    /// One accent token for SwiftUI and UIKit (the selected tab), so every selected state matches.
    static let uiAqua = uiDyn(0x186A7F, 0x7FD6CB)
    static let aqua = Color(uiAqua)
    static let cyan = dyn(0x0B4F6C, 0x8FD6EE)
    static let violet = dyn(0x7A5A22, 0xF3DCB0)
    static let good = dyn(0x1D7A5F, 0x6FDCA8)
    static let warn = dyn(0x9A6200, 0xFFC861)
    static let bad = dyn(0xB5432A, 0xFF7A59)
    /// Text on a primary (filled) button: Shell on Deep sea by day, the night ground on Sea foam at night.
    static let ink = dyn(0xFBF4E6, 0x062A3A)
    /// Fill of primary buttons, the chat bubble and the round badges.
    static let primary = dyn(0x0B4F6C, 0x7FD6CB)
    /// The panel that carries text over the beach scene: Shell at 93% by day, the night ground at 90%.
    static let panel = Color(UIColor { $0.userInterfaceStyle == .dark ? ui(0x062A3A, alpha: 0.9) : ui(0xFBF4E6, alpha: 0.93) })

    static let ocean = LinearGradient(colors: [primary, primary], startPoint: .leading, endPoint: .trailing)
    static let danger = LinearGradient(colors: [bad, bad], startPoint: .leading, endPoint: .trailing)
    static let background = LinearGradient(colors: [bg, bg], startPoint: .top, endPoint: .bottom)

    /// Charge ring colours: Lagoon into Sea foam, green while charging, Coral when low.
    static let ringNormal = [lagoon, seaFoam, lagoon]

    static func balanceColor(_ mv: Double) -> Color { mv <= 60 ? good : mv <= 100 ? warn : bad }
}

struct CardBox<Content: View>: View {
    var glow: Color? = nil
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content() }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .stroke(glow?.opacity(0.45) ?? Theme.edge, lineWidth: 1)
                    .animation(.easeInOut(duration: 0.6), value: glow)
            )
    }
}

struct SectionTitle: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.custom(BrandFont.soraBold, fixedSize: 18))
            .foregroundStyle(Theme.text)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, 22).padding(.bottom, 10).padding(.leading, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Text whose digits roll when the value changes.
struct RollingText: View {
    let text: String
    var color: Color = Theme.text
    var size: CGFloat = 20
    var weight: Font.Weight = .semibold

    var body: some View {
        Text(text)
            .font(.ds(size: size, weight: weight, design: .rounded))
            .foregroundStyle(color)
            .contentTransition(.numericText())
            .animation(.snappy, value: text)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
    }
}

struct Tile: View {
    let label: String
    let value: String?
    var caption: String? = nil
    var accent: Color = Theme.aqua
    var captionColor: Color = Theme.dim
    /// Smaller paddings and text, for the landscape Live screen in a short window.
    var compact = false

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 3 : 6) {
            HStack(spacing: 6) {
                Circle().fill(accent).frame(width: 6, height: 6)
                Text(label).font(.ds(size: compact ? 11 : 12)).foregroundStyle(Theme.dim).lineLimit(compact ? 1 : nil)
            }
            RollingText(text: value ?? "—", size: compact ? 17 : 20)
            if let caption {
                Text(caption).font(.ds(size: compact ? 11 : 12)).foregroundStyle(captionColor).lineLimit(compact ? 1 : nil)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(compact ? 10 : 14)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(Theme.edge, lineWidth: 1))
    }
}

struct KeyValue: View {
    let key: String
    let value: String?
    var color: Color = Theme.text

    init(_ key: String, _ value: String?, color: Color = Theme.text) {
        self.key = key
        self.value = value
        self.color = color
    }

    var body: some View {
        HStack {
            Text(key).font(.ds(size: 14)).foregroundStyle(Theme.dim)
            Spacer()
            RollingText(text: value ?? "—", color: color, size: 14, weight: .medium)
        }
        .padding(.vertical, 6)
    }
}

/// Low Power Mode is on: decorations that never stop moving stay still, as with Reduce Motion.
private var savingPower: Bool { ProcessInfo.processInfo.isLowPowerModeEnabled }

/// A small rounded pill, e.g. "Charging · DC". Drawn on a solid card ground with a thin status-coloured
/// edge, never on a tint of its own colour, so the label keeps at least 4.5:1 on Shell, white and at night.
struct Pill: View {
    let text: String
    let color: Color
    var pulse = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let moving = pulse && !reduceMotion && !savingPower
        HStack(spacing: 7) {
            // Clock-driven, so the dot pulses whenever `pulse` is on, however the pill appeared. 15 times a second
            // is enough for a small dot, on a screen that may stay on for hours.
            TimelineView(.animation(minimumInterval: 1.0 / 15, paused: !moving)) { context in
                let t = context.date.timeIntervalSinceReferenceDate
                let wave = (sin(t * .pi / 0.9) + 1) / 2
                Circle().fill(color).frame(width: 7, height: 7).opacity(moving ? 0.45 + 0.55 * wave : 1)
            }
            Text(text).font(.ds(size: 12, weight: .semibold)).foregroundStyle(color)
        }
        .padding(.horizontal, 12).padding(.vertical, 5)
        .background(Theme.card, in: Capsule())
        .overlay(Capsule().stroke(color.opacity(0.55), lineWidth: 1))
    }
}

/// The charge ring: a gradient arc that eases to the new value, with a soft glow,
/// a sweeping shine while charging and a gentle breathing while live.
struct SocRing<Center: View>: View {
    let soc: Double?
    let charging: Bool
    let live: Bool
    var size: CGFloat = 230
    @ViewBuilder let center: () -> Center

    @State private var breathe = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var colors: [Color] {
        if charging { return [Theme.good, Theme.aqua, Theme.good] }
        if let soc, soc < 20 { return [Theme.coral, Theme.sunshine, Theme.coral] }
        return Theme.ringNormal
    }

    var body: some View {
        let fraction = Swift.min(Swift.max((soc ?? 0) / 100, 0), 1)
        let style = StrokeStyle(lineWidth: 18, lineCap: .round)
        let calm = reduceMotion || savingPower
        ZStack {
            Circle().trim(from: 0, to: 0.75).stroke(Theme.track, style: style).rotationEffect(.degrees(135))
            if soc != nil {
                Circle()
                    .trim(from: 0, to: 0.75 * fraction)
                    .stroke(AngularGradient(colors: colors, center: .center, startAngle: .degrees(0), endAngle: .degrees(270)), style: style)
                    .rotationEffect(.degrees(135))
                    .shadow(color: colors[0].opacity(live ? (breathe ? 0.55 : 0.2) : 0.12), radius: 16)
                    .animation(.easeInOut(duration: 1.2), value: fraction)
                if charging && fraction > 0.02 && !calm {
                    ChargeSweep(fraction: fraction)
                }
            }
            VStack(spacing: 2) { center() }
        }
        .padding(16)
        .frame(width: size, height: size)
        .onAppear { setBreathing(!calm) }
        .onChange(of: calm) { _, now in setBreathing(!now) }
    }

    private func setBreathing(_ on: Bool) {
        withAnimation(on ? Animation.easeInOut(duration: 1.8).repeatForever(autoreverses: true) : Animation.default) { breathe = on }
    }
}

/// While charging, a bright streak runs from the start of the arc to the current charge, then starts again.
/// It is driven by the clock rather than a one-off animation, so it always moves, however the ring
/// appeared, and it stays inside the filled part as the charge rises.
private struct ChargeSweep: View {
    let fraction: Double
    private let period = 2.4
    private let length = 0.06

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 20)) { context in
            let t = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: period) / period
            let end = 0.75 * fraction
            let head = end * t
            let tail = Swift.max(head - length, 0)
            // Fade in at the start and out at the end so the jump back to the start isn't visible.
            let fade = Swift.min(t / 0.15, (1 - t) / 0.15, 1)
            Circle()
                .trim(from: tail, to: Swift.max(head, tail + 0.0005))
                .stroke(Theme.shell.opacity(0.9 * fade), style: StrokeStyle(lineWidth: 7, lineCap: .round))
                .rotationEffect(.degrees(135))
        }
        .allowsHitTesting(false)
    }
}

/// Animated horizontal bar.
struct MeterBar: View {
    let fraction: Double
    var gradient = Theme.ocean

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.track)
                Capsule().fill(gradient)
                    .frame(width: geo.size.width * Swift.min(Swift.max(fraction, 0.02), 1))
                    .animation(.easeInOut(duration: 0.9), value: fraction)
            }
        }
        .frame(height: 8)
    }
}

struct GradientButton: View {
    let title: String
    var enabled = true
    var gradient = Theme.ocean
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.ds(size: 16, weight: .bold))
                .foregroundStyle(enabled ? Theme.ink : Theme.dim)
                .frame(maxWidth: .infinity, minHeight: 52)
                .background {
                    if enabled {
                        Capsule().fill(gradient)
                    } else {
                        Capsule().fill(Theme.track)
                    }
                }
        }
        .disabled(!enabled)
        .buttonStyle(PressStyle())
    }
}

struct GhostButton: View {
    let title: String
    var color: Color = Theme.aqua
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.ds(size: 15, weight: .semibold))
                .foregroundStyle(color)
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(Theme.card, in: Capsule())
                .overlay(Capsule().stroke(color.opacity(0.55), lineWidth: 1.5))
        }
        .buttonStyle(PressStyle())
    }
}

/// Slight shrink while pressed.
struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}

/// Widest a single-column page gets, so a landscape screen reads like a column instead of stretching edge to edge.
let readableWidth: CGFloat = 720

/// True when the window is wider than it is tall: every iPhone in landscape has a compact height.
extension EnvironmentValues {
    var isLandscape: Bool { verticalSizeClass == .compact }
}

extension View {
    /// Centres the content in a column no wider than `readableWidth`. On a phone in portrait it changes nothing.
    func readableColumn() -> some View {
        frame(maxWidth: readableWidth).frame(maxWidth: .infinity)
    }
}

/// Scrolling page with the app header. `title` names the tab under a small "Ocean Live"; `band` swaps the
/// beach scene for the slimmer Deep sea band with a Sea foam wave (the Trips mock-up), for the inner tabs.
struct Page<Content: View>: View {
    @EnvironmentObject var car: Car
    @Environment(\.isLandscape) private var landscape
    var title: String? = nil
    var band = false
    @ViewBuilder let content: () -> Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Header(status: car.state.status, adapter: car.state.adapterName, watching: car.state.watching,
                       watchStatus: car.state.watchStatus, compact: landscape, title: title, band: band)
                content()
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 24)
            .readableColumn()
        }
        .scrollIndicators(.hidden)
        // Number pads have no return key: dragging the page puts the keyboard away.
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.background.ignoresSafeArea())
    }
}

/// The Driftwood beach scene (brand/driftwood.md): sky gradient, the sun with a soft halo, three smooth
/// wave bands and a sand strip along the bottom. Decoration only: text never sits on it directly.
/// At night the sky darkens and the sun becomes a pale moon, as on the car screen.
struct BeachScene: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let night = scheme == .dark
        GeometryReader { geo in
            let w = geo.size.width
            let h = geo.size.height
            let sunSize = Swift.min(h * 0.3, 64)
            ZStack {
                LinearGradient(colors: night ? [Color(hex: 0x071C2E), Color(hex: 0x123F5A), Color(hex: 0x2A4F5E)]
                                             : [Color(hex: 0x8FD6EE), Color(hex: 0xDFF3F8), Color(hex: 0xF8E3BD)],
                               startPoint: .top, endPoint: .bottom)
                let sun = night ? Color(hex: 0xF4EFD8) : Theme.sunshine
                Circle().fill(sun.opacity(0.25)).frame(width: sunSize * 1.6, height: sunSize * 1.6)
                    .position(x: w - sunSize * 1.4, y: h * 0.3)
                Circle().fill(sun).frame(width: sunSize, height: sunSize)
                    .position(x: w - sunSize * 1.4, y: h * 0.3)
                WaveBand(top: 0.56, rise: 0.05).fill(Color(hex: 0x5CB8C9))
                WaveBand(top: 0.66, rise: -0.045).fill(Theme.lagoon)
                WaveBand(top: 0.76, rise: 0.04).fill(Theme.deepSea)
                WaveBand(top: 0.88, rise: -0.025).fill(night ? Color(hex: 0x5B5440) : Theme.sand)
                WaveBand(top: 0.95, rise: 0.015).fill(night ? Color(hex: 0x4C4636) : Color(hex: 0xEAD0A0))
            }
        }
        .clipped()
        .accessibilityHidden(true)
    }
}

/// A band filled from a smooth wave line (two cubic curves, never a zigzag) down to the bottom edge.
/// `top` is where the line sits as a share of the height, `rise` how far the first crest lifts.
struct WaveBand: Shape {
    let top: CGFloat
    let rise: CGFloat

    func path(in r: CGRect) -> Path {
        let y = r.minY + r.height * top
        let a = r.height * rise
        let w = r.width
        var p = Path()
        p.move(to: CGPoint(x: r.minX, y: y))
        p.addCurve(to: CGPoint(x: r.minX + w * 0.54, y: y),
                   control1: CGPoint(x: r.minX + w * 0.18, y: y - a), control2: CGPoint(x: r.minX + w * 0.36, y: y + a))
        p.addCurve(to: CGPoint(x: r.maxX, y: y),
                   control1: CGPoint(x: r.minX + w * 0.72, y: y - a), control2: CGPoint(x: r.minX + w * 0.86, y: y + a * 0.6))
        p.addLine(to: CGPoint(x: r.maxX, y: r.maxY))
        p.addLine(to: CGPoint(x: r.minX, y: r.maxY))
        p.closeSubpath()
        return p
    }
}

/// The Sea foam wave line under the Deep sea band.
struct WaveLine: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        let mid = r.midY
        let a = r.height * 0.4
        let step = r.width / 6
        p.move(to: CGPoint(x: r.minX, y: mid))
        for i in 0..<6 {
            let x0 = r.minX + step * CGFloat(i)
            let up: CGFloat = i.isMultiple(of: 2) ? -a : a
            p.addCurve(to: CGPoint(x: x0 + step, y: mid),
                       control1: CGPoint(x: x0 + step * 0.35, y: mid + up), control2: CGPoint(x: x0 + step * 0.65, y: mid + up))
        }
        return p
    }
}

struct Header: View {
    @EnvironmentObject var car: Car
    @State private var showAsk = false
    let status: Status
    let adapter: String?
    var watching = false
    var watchStatus = V12Watch.statusText
    /// One short line (title, status dot, connection text) to save height in landscape.
    var compact = false
    /// The tab's name, shown large under a small "Ocean Live". Without it the large title is "Ocean Live".
    var title: String? = nil
    /// Deep sea band instead of the beach scene.
    var band = false

    var body: some View {
        if compact {
            HStack(spacing: 10) {
                Text(verbatim: "Ocean Live").font(.ds(size: 18, weight: .bold)).foregroundStyle(Theme.text).lineLimit(1)
                statusDot(onDark: false)
                Text(subtitle).font(.ds(size: 14)).foregroundStyle(Theme.dim).lineLimit(1)
                Spacer(minLength: 0)
                askButton(onDark: false)
            }
            .padding(.horizontal, 14).padding(.vertical, 6)
            .background(Theme.card, in: Capsule())
            .padding(.vertical, 6)
            .sheet(isPresented: $showAsk) { AskView().environmentObject(car) }
        } else if band {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        if title != nil {
                            Text(verbatim: "Ocean Live").font(.ds(size: 15, weight: .bold)).foregroundStyle(Color(hex: 0xD6ECEE))
                        }
                        Text(title ?? "Ocean Live").font(.custom(BrandFont.soraBold, fixedSize: 30))
                            .foregroundStyle(Theme.shell).accessibilityAddTraits(.isHeader)
                            .lineLimit(1).minimumScaleFactor(0.7)
                        HStack(spacing: 8) {
                            statusDot(onDark: true)
                            Text(subtitle).font(.ds(size: 15)).foregroundStyle(Color(hex: 0xD6ECEE))
                        }
                    }
                    Spacer()
                    askButton(onDark: true)
                }
                WaveLine().stroke(Theme.seaFoam, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                    .frame(height: 22).padding(.top, 4).accessibilityHidden(true)
            }
            .padding(.horizontal, 20).padding(.top, 16).padding(.bottom, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.deepSea)
            .padding(.horizontal, -18)
            .padding(.bottom, 8)
            .sheet(isPresented: $showAsk) { AskView().environmentObject(car) }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                BeachScene().frame(height: 176).padding(.horizontal, -18)
                // Text sits on a near-opaque Shell panel over the bottom of the scene, never on the sky or waves.
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 3) {
                        if title != nil {
                            Text(verbatim: "Ocean Live").font(.ds(size: 15, weight: .bold)).foregroundStyle(Theme.aqua)
                        }
                        Text(title ?? "Ocean Live").font(.custom(BrandFont.soraBold, fixedSize: 32))
                            .foregroundStyle(Theme.text).accessibilityAddTraits(.isHeader)
                            .lineLimit(1).minimumScaleFactor(0.7)
                        HStack(spacing: 8) {
                            statusDot(onDark: false)
                            Text(subtitle).font(.ds(size: 15)).foregroundStyle(Theme.dim)
                        }
                    }
                    Spacer()
                    askButton(onDark: false)
                }
                .padding(.horizontal, 18).padding(.vertical, 14)
                .background(Theme.panel, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).stroke(Theme.edge, lineWidth: 1))
                .padding(.top, -58)
                .padding(.bottom, 6)
            }
            .sheet(isPresented: $showAsk) { AskView().environmentObject(car) }
        }
    }

    /// The round "?" button that opens "Any questions?". Hidden in builds without the proxy address.
    @ViewBuilder private func askButton(onDark: Bool) -> some View {
        if Ask.enabled {
            let color = onDark ? Theme.shell : Theme.aqua
            Button { showAsk = true } label: {
                Text(verbatim: "?").font(.ds(size: 18, weight: .bold)).foregroundStyle(color)
                    .frame(width: 44, height: 44)
                    .overlay(Circle().stroke(color.opacity(0.6), lineWidth: 1.5))
            }
            .accessibilityLabel(Text("Any questions?"))
        }
    }

    private func statusDot(onDark: Bool) -> some View {
        let color = dot(onDark: onDark)
        return Circle().fill(color).frame(width: 10, height: 10)
            .shadow(color: color.opacity(0.6), radius: status == .live ? 6 : 0)
            .animation(.easeInOut(duration: 0.5), value: status)
            .animation(.easeInOut(duration: 0.5), value: watching)
    }

    private var subtitle: String {
        switch status {
        case .live: return String(localized: "Connected to \(adapter ?? String(localized: "adapter"))")
        case .connecting: return String(localized: "Connecting")
        case .reconnecting: return String(localized: "Reconnecting")
        case .scanning: return String(localized: "Looking for adapters")
        case .idle, .error: return watching ? watchStatus : String(localized: "Not connected")
        }
    }

    /// On the Deep sea band the night colours read better than the day ones.
    private func dot(onDark: Bool) -> Color {
        switch status {
        case .live: return onDark ? Theme.seaFoam : Theme.good
        case .connecting, .reconnecting, .scanning: return onDark ? Theme.sunshine : Theme.warn
        default: return watching ? (onDark ? Theme.sand : Theme.violet) : (onDark ? Color(hex: 0xA9CDD2) : Theme.dim)
        }
    }
}
