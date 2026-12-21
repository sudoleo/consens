import Foundation

/// How the widget writes its figures, in the reader's locale. A widget has
/// the width of a word per figure: exact where that fits, abbreviated where
/// it would not, never a precision the figure does not have.
public enum OpsFormat {
    /// A count: exact below 10,000, beyond that as short as the locale
    /// writes it (12K; German keeps 12.345, it abbreviates only millions).
    public static func count(_ value: Int, locale: Locale) -> String {
        value < 10_000
            ? value.formatted(.number.locale(locale))
            : value.formatted(.number.notation(.compactName).locale(locale))
    }

    /// A count in the width of four digits, as inside the lock screen's
    /// ring: up to 9999 without a thousands separator, which would cost a
    /// digit's room; beyond that as `count` writes it.
    public static func tightCount(_ value: Int, locale: Locale) -> String {
        value < 10_000
            ? value.formatted(.number.grouping(.never).locale(locale))
            : count(value, locale: locale)
    }

    /// Euros as the costs of a day run: cents while they matter, whole
    /// euros from 100, short from 10,000. A cost under a cent is not zero
    /// and does not say so.
    public static func euros(_ spend: OpsSnapshot.Spend, locale: Locale) -> String {
        let euros = spend.euros
        let currency = Decimal.FormatStyle.Currency(code: "EUR", locale: locale)
        switch euros {
        case 0:
            return euros.formatted(currency.precision(.fractionLength(0)))
        case ..<Decimal(string: "0.01")!:
            return "< " + Decimal(string: "0.01")!.formatted(currency)
        case ..<100:
            return euros.formatted(currency.precision(.fractionLength(2)))
        case ..<10_000:
            return euros.formatted(currency.precision(.fractionLength(0)))
        default:
            return euros.formatted(currency.notation(.compactName))
        }
    }

    /// A change as a signed whole percentage: +22 %, -5 %, 0 %.
    public static func change(_ change: OpsSnapshot.Change, locale: Locale) -> String {
        (Double(change.percent) / 100).formatted(
            .percent.sign(strategy: .always(includingZero: false)).precision(.fractionLength(0)).locale(locale))
    }

    /// A search position, to a tenth: 14.2.
    public static func position(_ value: Double, locale: Locale) -> String {
        value.formatted(.number.precision(.fractionLength(1)).locale(locale))
    }
}
