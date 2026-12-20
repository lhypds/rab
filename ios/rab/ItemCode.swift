import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

/// An item's number, for people to say and write down, as the website shows it
/// (itemCode in src/utils/format.js): made from its id on rab — the millisecond
/// it was made — and nothing else, so it is never kept and never changes. Eight
/// characters: the year's last two digits, in Japan's time; the month as a
/// letter (J F M A Y U L G S O N D); then the second within that month, counted
/// in letters, A for nought, five of them. "26DDSLUV" is 2026-12-20 14:54:33.
/// Nil for what is not on rab, which has no id there.
enum ItemCode {
    private static let months = Array("JFMAYULGSOND")

    static func of(_ id: String?) -> String? {
        guard let id, let stamp = Double(id), stamp > 0 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        guard let japan = TimeZone(identifier: "Asia/Tokyo") else { return nil }
        calendar.timeZone = japan
        let date = Date(timeIntervalSince1970: stamp / 1000)
        let parts = calendar.dateComponents([.year, .month], from: date)
        guard let year = parts.year, let month = parts.month,
              let start = calendar.date(from: DateComponents(year: year, month: month, day: 1))
        else { return nil }
        var second = Int(floor(date.timeIntervalSince(start)))
        var letters = ""
        for _ in 0..<5 {
            letters = String(UnicodeScalar(UInt8(65 + second % 26))) + letters
            second /= 26
        }
        let yy = String(format: "%02d", year % 100)
        let mm = String(months[month - 1])
        return yy + mm + letters
    }

    /// The number as a QR code, sharp at any size.
    static func qr(_ code: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(code.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage,
              let image = CIContext().createCGImage(output, from: output.extent)
        else { return nil }
        return UIImage(cgImage: image)
    }
}

/// The number as the website shows it: white on black, in the monospaced type.
struct ItemCodeBadge: View {
    let code: String
    var size: CGFloat = 13

    var body: some View {
        Text(verbatim: code)
            .font(.system(size: size, weight: .regular, design: .monospaced))
            .tracking(size * 0.04)
            .foregroundStyle(.white)
            .padding(.horizontal, size * 0.3)
            .background(Color.black)
    }
}

/// A row of an item's page that shows its number: pressed, the number is
/// shown large, with its QR code (`itemCodeDialog`). Nothing where it has
/// none — not on rab yet.
struct ItemCodeRow: View {
    let id: String?
    @Binding var shown: String?

    var body: some View {
        if let code = ItemCode.of(id) {
            Button {
                shown = code
            } label: {
                HStack {
                    Text("Item code")
                    Spacer(minLength: 8)
                    ItemCodeBadge(code: code)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(StillButtonStyle())
        }
    }
}

/// The number large, in a box in the middle of the screen: pressed, it is
/// copied; under it, as wide as it, its QR code.
private struct ItemCodeDialog: ViewModifier {
    @Binding var code: String?
    @State private var copied = false

    private static let width: CGFloat = 180

    func body(content: Content) -> some View {
        content.overlay {
            if let shown = code {
                ZStack {
                    Color.black.opacity(0.25)
                        .ignoresSafeArea()
                        .onTapGesture { code = nil }
                    VStack(spacing: 12) {
                        Text("Item code")
                            .fontWeight(.semibold)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Button {
                            UIPasteboard.general.string = shown
                            UINotificationFeedbackGenerator().notificationOccurred(.success)
                            copied = true
                            Task {
                                try? await Task.sleep(for: .seconds(1.5))
                                copied = false
                            }
                        } label: {
                            Text(verbatim: shown)
                                .font(.system(size: 26, weight: .regular, design: .monospaced))
                                .tracking(1)
                                .foregroundStyle(.white)
                                .frame(width: Self.width)
                                .padding(.vertical, 4)
                                .background(Color.black)
                        }
                        if let image = ItemCode.qr(shown) {
                            Image(uiImage: image)
                                .interpolation(.none)
                                .resizable()
                                .padding(12)
                                .frame(width: Self.width, height: Self.width)
                                .background(Color.white)
                                .border(Color.black, width: 1)
                                .accessibilityLabel(Text(verbatim: shown))
                        }
                        // Said for a moment, where it was copied.
                        Text("Item code copied")
                            .font(Compact.small)
                            .foregroundStyle(.secondary)
                            .opacity(copied ? 1 : 0)
                    }
                    .buttonStyle(StillButtonStyle())
                    .font(Compact.font)
                    .padding(Compact.margin)
                    .frame(width: 260)
                    .background(Rab.background, in: RoundedRectangle(cornerRadius: Compact.corner + 4))
                    .compositingGroup()
                    .shadow(color: .black.opacity(0.15), radius: 12, y: 4)
                    .accessibilityAddTraits(.isModal)
                }
            }
        }
        .transaction { $0.animation = nil }
    }
}

extension View {
    /// Shows an item's number large, with its QR code, while `code` is set.
    func itemCodeDialog(code: Binding<String?>) -> some View {
        modifier(ItemCodeDialog(code: code))
    }
}
