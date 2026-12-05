//! How much one pack of a product holds, and how many packs an amount of an ingredient needs.

use super::Product;

const MAX_PACKAGES: u32 = 999;
/// Pack sizes derived from prices are not exact: 1000 g in "499.8 g" packs is still two.
const TOLERANCE: f64 = 0.01;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Amount {
    Grams(f64),
    Millilitres(f64),
    Pieces(f64),
}

/// An ingredient's quantity as something a pack can be compared with. Spoons, pinches, "al gusto"
/// and a missing quantity cannot.
pub fn needed(quantity: Option<f64>, unit: &str) -> Option<Amount> {
    let q = quantity.filter(|q| *q > 0.0)?;
    match unit {
        "g" => Some(Amount::Grams(q)),
        "kg" => Some(Amount::Grams(q * 1000.0)),
        "ml" => Some(Amount::Millilitres(q)),
        "l" => Some(Amount::Millilitres(q * 1000.0)),
        "ud" => Some(Amount::Pieces(q)),
        _ => None,
    }
}

/// What one pack holds. Mercadona says it; for Consum it follows from the price and the price per
/// kilo, litre or unit.
pub fn pack_size(product: &Product) -> Option<Amount> {
    let (size, format) = match (product.unit_size, product.size_format.as_deref()) {
        (Some(size), Some(format)) => (size, format.to_lowercase()),
        _ => {
            let size = product.price? / product.reference_price.filter(|r| *r > 0.0)?;
            (size, product.reference_format.as_deref()?.to_lowercase())
        }
    };
    let amount = match format.as_str() {
        "kg" => Amount::Grams(round_size(size * 1000.0)),
        "l" => Amount::Millilitres(round_size(size * 1000.0)),
        "ud" => Amount::Pieces(size.round()),
        _ => return None,
    };
    match amount {
        Amount::Grams(n) | Amount::Millilitres(n) | Amount::Pieces(n) => (n > 0.0).then_some(amount),
    }
}

/// Undoes the rounding of the prices a size was derived from: packs come in whole grams, and in
/// steps of five from 100 up.
fn round_size(size: f64) -> f64 {
    if size >= 100.0 { (size / 5.0).round() * 5.0 } else { size.round() }
}

/// True for a product sold as one piece, whatever it weighs ("Pimiento rojo").
fn is_single_piece(product: &Product) -> bool {
    matches!(product.packaging.as_deref(), Some("Pieza" | "Unidad"))
}

pub fn countable(product: &Product) -> bool {
    is_single_piece(product) || matches!(pack_size(product), Some(Amount::Pieces(_)))
}

pub fn is_bulk(product: &Product) -> bool {
    matches!(pack_size(product), Some(Amount::Grams(n) | Amount::Millilitres(n)) if n > 2500.0)
}

/// The exact number of packs the amount takes up (0.3 for 300 g of a 1 kg bag); `None` when the
/// units cannot be compared.
pub fn packs_used(quantity: Option<f64>, unit: &str, product: &Product) -> Option<f64> {
    match needed(quantity, unit)? {
        Amount::Pieces(n) if is_single_piece(product) => Some(n),
        needed => match (needed, pack_size(product)?) {
            (Amount::Grams(n), Amount::Grams(size))
            | (Amount::Millilitres(n), Amount::Millilitres(size))
            | (Amount::Pieces(n), Amount::Pieces(size)) => Some(n / size),
            _ => None,
        },
    }
}

/// How many packs to buy, and whether that was calculated. One, not calculated, when the units
/// cannot be compared.
pub fn packages(quantity: Option<f64>, unit: &str, product: &Product) -> (u32, bool) {
    match packs_used(quantity, unit, product) {
        Some(used) => ((used - TOLERANCE).ceil().clamp(1.0, f64::from(MAX_PACKAGES)) as u32, true),
        None => (1, false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::matching::tests::product;

    fn mercadona(size: f64, format: &str) -> Product {
        let mut p = product("x", "c", "s");
        p.unit_size = Some(size);
        p.size_format = Some(format.into());
        p
    }

    fn consum(price: f64, reference: f64, format: &str) -> Product {
        let mut p = product("x", "c", "s");
        (p.unit_size, p.size_format) = (None, None);
        (p.price, p.reference_price, p.reference_format) = (Some(price), Some(reference), Some(format.into()));
        p
    }

    #[test]
    fn rounds_up_to_whole_packs() {
        let half_kilo = mercadona(0.5, "kg");
        assert_eq!(packages(Some(1200.0), "g", &half_kilo), (3, true));
        assert_eq!(packages(Some(1.0), "kg", &half_kilo), (2, true));
        assert_eq!(packages(Some(10.0), "g", &half_kilo), (1, true));
        assert_eq!(packages(Some(1.5), "l", &mercadona(1.0, "l")), (2, true));
        assert_eq!(packages(Some(750.0), "ml", &mercadona(0.25, "l")), (3, true));
        assert_eq!(packages(Some(14.0), "ud", &mercadona(12.0, "ud")), (2, true));
    }

    #[test]
    fn gives_one_uncalculated_pack_when_units_cannot_be_compared() {
        let bag = mercadona(1.0, "kg");
        for (quantity, unit) in [(Some(2.0), "ud"), (Some(2.0), "cucharada"), (Some(1.0), "pizca"), (None, "g"), (Some(500.0), "ml")] {
            assert_eq!(packages(quantity, unit, &bag), (1, false), "{quantity:?} {unit}");
        }
        assert_eq!(packages(Some(100.0), "g", &mercadona(3.0, "m")), (1, false));
    }

    #[test]
    fn counts_pieces_sold_one_by_one() {
        let mut pepper = mercadona(0.34, "kg");
        pepper.packaging = Some("Pieza".into());
        assert_eq!(packages(Some(3.0), "ud", &pepper), (3, true));
        assert_eq!(packages(Some(500.0), "g", &pepper), (2, true));
    }

    #[test]
    fn derives_consum_sizes_from_the_prices() {
        assert_eq!(pack_size(&consum(1.20, 4.8, "kg")), Some(Amount::Grams(250.0)));
        assert_eq!(pack_size(&consum(0.95, 11.18, "kg")), Some(Amount::Grams(85.0)));
        assert_eq!(pack_size(&consum(0.89, 1.78, "L")), Some(Amount::Millilitres(500.0)));
        assert_eq!(pack_size(&consum(2.25, 0.188, "ud")), Some(Amount::Pieces(12.0)));
        assert_eq!(pack_size(&consum(1.0, 0.0, "kg")), None);
        assert_eq!(packages(Some(1000.0), "g", &consum(1.55, 3.103, "kg")), (2, true));
    }
}
