import SwiftUI

/// Driftwood type: Sora for headings and big numbers, Nunito Sans for body text and labels.
/// The font files are bundled in Shared/Fonts (SIL Open Font License, see the OFL-*.txt files next to them)
/// and listed under UIAppFonts in each target's Info.plist, so nothing is loaded over the network.
enum BrandFont {
    static let soraBold = "Sora-Bold"
    static let soraSemiBold = "Sora-SemiBold"
    static let nunito = "NunitoSans-Normal"
    static let nunitoSemiBold = "NunitoSans-NormalSemiBold"
    static let nunitoBold = "NunitoSans-NormalBold"

    /// No text smaller than this. The watch keeps its own small sizes (its screen is a few centimetres wide).
    #if os(watchOS)
    static let minimumSize: CGFloat = 11
    #else
    static let minimumSize: CGFloat = 13
    #endif
}

extension Font {
    /// The brand font for a size and weight, used where the app had `.system(size:weight:design:)`.
    /// `.rounded` (numbers) and bold text from 20 pt up get Sora; everything else Nunito Sans.
    /// `.monospaced` (fault code lists, raw replies) stays the system monospaced font.
    /// Fixed sizes, like the system sizes they replace, so layouts stay as they were.
    static func ds(size: CGFloat, weight: Font.Weight = .regular, design: Font.Design = .default) -> Font {
        let size = Swift.max(size, BrandFont.minimumSize)
        if design == .monospaced { return .system(size: size, weight: weight, design: .monospaced) }
        let bold = weight == .bold || weight == .heavy || weight == .black
        let semibold = weight == .semibold || weight == .medium
        if design == .rounded || (bold && size >= 20) {
            return .custom(bold ? BrandFont.soraBold : BrandFont.soraSemiBold, fixedSize: size)
        }
        return .custom(bold ? BrandFont.nunitoBold : semibold ? BrandFont.nunitoSemiBold : BrandFont.nunito, fixedSize: size)
    }
}
