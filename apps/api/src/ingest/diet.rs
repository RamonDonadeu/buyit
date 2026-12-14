//! Simple, explainable diet rules (by category and product name). They only remove products that ARE
//! or clearly CONTAIN meat/fish (vegetarian) or any animal product (vegan). They do not look at
//! ingredients lists, by-products or traces. Names are matched lowercase and without accents.

use sqlx::PgPool;

/// Not food (or food for pets): diet rules never hide these ("leche corporal", cat food with chicken…).
pub const NON_FOOD_CAT1: &[&str] =
    &["Cuidado del cabello", "Cuidado facial y corporal", "Fitoterapia y parafarmacia", "Limpieza y hogar", "Maquillaje"];

/// Pet food is exempt too, but only when the name says so: a store category mapped to "Mascotas" by
/// mistake must not let human food (e.g. frozen chicken) skip the filter.
const PET_WORDS: &str = r"\m(gatos?|gatitos?|perros?|cachorros?|felinos?|caninos?|mascotas?|pajaros?|aves exoticas|roedores|hamster|conejos? enanos?|peces|tortugas?)\M";

/// Shared-tree categories that are meat or fish.
pub const MEAT_FISH_CAT1: &[&str] = &["Carne", "Marisco y pescado"];
pub const MEAT_FISH_CAT2: &[&str] = &[
    "Aves y jamón cocido",
    "Bacón y salchichas",
    "Chopped y mortadela",
    "Embutido curado",
    "Jamón serrano",
    "Paté y sobrasada",
    "Atún y otras conservas de pescado",
    "Berberechos y mejillones",
    // Congelados › Carne / Pescado
    "Carne",
    "Pescado",
];

/// Words in a product name that mean meat or fish (whole words, optional plural).
pub const MEAT_FISH_WORDS: &[&str] = &[
    "carnes?", "pollos?", "pechugas?", "muslos?", "alitas?", "pavos?", "patos?", "codornices", "codorniz",
    "cerdos?", "ternera", "vacuno", "buey", "cordero", "conejo", "jabali", "ciervo", "solomillos?", "lomos?",
    "costillas?", "chuletas?", "entrecot", "albondigas?", "kebab", "nuggets?", "hamburguesas?",
    "jamon", "jamoncitos?", "lacon", "cecina", "chorizos?", "salchichon", "salchichas?", "fuet", "longanizas?",
    "butifarras?", "morcillas?", "sobrasada", "mortadela", "chopped", "bacon", "beicon", "panceta", "foie",
    "pates?", "carpaccio", "gelatinas?",
    "pescados?", "mariscos?", "atun", "bonito", "salmon", "merluza", "pescadilla", "bacalao", "rape", "lubina",
    "trucha", "emperador", "sardinas?", "sardinillas", "caballa", "anchoas?", "boquerones", "boqueron",
    "gambas?", "langostinos?", "calamares", "calamar", "pulpo", "sepia", "chipirones", "mejillones", "mejillon",
    "almejas?", "berberechos?", "navajas?", "surimi", "gulas?", "huevas", "caviar",
];

/// Words that mean dairy, egg or honey (animal products a vegan avoids).
pub const ANIMAL_PRODUCT_WORDS: &[&str] = &[
    "leches?", "chocoleche", "lechera", "lacteos?", "quesos?", "quesitos?", "yogures", "yogur", "kefir", "nata", "mantequilla", "cuajada",
    "requeson", "mozzarella", "parmesano", "cheddar", "gouda", "emmental", "brie", "burrata", "ricotta",
    "mascarpone", "natillas", "flan(es)?", "helados?", "huevos?", "miel", "caseina",
];

/// Categories that are dairy/egg by nature (plant-based items inside are rescued by name).
pub const ANIMAL_PRODUCT_CAT2: &[&str] = &[
    "Queso curado, semicurado y tierno",
    "Queso lonchas, rallado y en porciones",
    "Queso untable, fresco y especialidades",
    "Huevos",
    "Leche y bebidas vegetales",
    "Bífidus",
    "Flan y natillas",
    "Yogures desnatados",
    "Yogures griegos",
    "Yogures líquidos",
    "Yogures naturales y sabores",
    "Yogures y postres infantiles",
];

/// The product says it is plant-based: keep it even if its category or a word above says otherwise.
const PLANT_BASED: &str = r"\m(vegetal(es)?|vegan[oa]s?|veggie|tofu|seitan|heura|texturizad[oa])\M";
/// …but "en aceite vegetal" / "grasa vegetal" describe an ingredient, not the product.
const PLANT_BASED_FALSE_FRIENDS: &str = r"(aceites?|grasas?) vegetal";
/// Plant drinks and desserts that live among dairy ("Bebida de avena", "Leche de coco", "Postre de soja").
/// The plant word must come right after (optionally "vegetal" / "de"): "Chocolate con leche y almendras"
/// is milk chocolate, not almond milk.
const PLANT_DAIRY_ALTERNATIVE: &str = concat!(
    r"\m(bebidas?( vegetal(es)?)? (de |a base de )?|(leches?|yogur(es)?|postres?|natas?|quesos?)( vegetal(es)?)? (de |a base de ))",
    r"(avena|soja|almendras?|arroz|coco|avellanas?|anacardos?|espelta|guisantes?)\M"
);

fn words(list: &[&str]) -> String {
    format!(r"\m({})\M", list.join("|"))
}

fn owned(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// Recomputes not_vegetarian / not_vegan for every product.
pub async fn refresh_diet(db: &PgPool) -> sqlx::Result<()> {
    let name = "f_unaccent(lower(name))";
    let plant_based = format!("({name} ~ $1 and {name} !~ $2)");
    let plant_alternative = format!("({name} ~ $3 or cat2 = 'Postres de soja')");
    let meat_fish = format!("(cat1 = any($4) or cat2 = any($5) or {name} ~ $6)");
    let animal = format!("(cat2 = any($7) or {name} ~ $8)");
    let food = format!("((cat1 is null or not cat1 = any($9)) and not (cat1 = 'Mascotas' and {name} ~ $10))");
    let sql = format!(
        "update products set
           not_vegetarian = coalesce({food} and {meat_fish} and not {plant_based}, false),
           not_vegan = coalesce(
             {food} and (({meat_fish} and not {plant_based}) or ({animal} and not {plant_based} and not {plant_alternative})),
             false)"
    );
    let started = std::time::Instant::now();
    let updated = sqlx::query(&sql)
        .bind(PLANT_BASED)
        .bind(PLANT_BASED_FALSE_FRIENDS)
        .bind(PLANT_DAIRY_ALTERNATIVE)
        .bind(owned(MEAT_FISH_CAT1))
        .bind(owned(MEAT_FISH_CAT2))
        .bind(words(MEAT_FISH_WORDS))
        .bind(owned(ANIMAL_PRODUCT_CAT2))
        .bind(words(ANIMAL_PRODUCT_WORDS))
        .bind(owned(NON_FOOD_CAT1))
        .bind(PET_WORDS)
        .execute(db)
        .await?
        .rows_affected();
    tracing::info!(products = updated, duration_ms = started.elapsed().as_millis() as u64, "diet flags refreshed");
    Ok(())
}
