//! Turns a generic ingredient ("arroz", "2 ud huevos") into catalog products. A product is a
//! candidate when its name holds every word of the ingredient; candidates are then ranked so that
//! the basic food comes before whatever merely mentions it ("leche" before "chocolate con leche").
//! `hints.txt` adds what the names cannot tell, mostly the category an ingredient belongs to.

pub mod packages;

use std::sync::LazyLock;

use sqlx::PgPool;
use uuid::Uuid;

use crate::search::{normalize, synonyms_of};

/// Words that carry no meaning of their own.
const STOPWORDS: [&str; 19] =
    ["de", "del", "la", "el", "las", "los", "en", "y", "e", "o", "a", "al", "con", "para", "un", "una", "unos", "unas", "su"];
/// "dientes de ajo" is "ajo": what comes before "de" here only says how much of it.
const MEASURES: [&str; 8] = ["diente", "rama", "chorro", "chorrito", "pizca", "punado", "cucharada", "cucharadita"];
/// Words of a product name that say nothing about what the food is: brands of the stores' own
/// products and containers.
const NOISE: [&str; 20] = [
    "hacendado", "consum", "eco", "bosque", "verde", "paquete", "bote", "malla", "bandeja", "botella", "tarro", "brik",
    "pack", "lata", "bolsa", "caja", "garrafa", "pieza", "unidad", "envase",
];
/// Each of these turns the food into a particular kind of it: fine when asked for, not by default.
const VARIANTS: [&str; 42] = [
    "integral", "ecologico", "ecologica", "bio", "light", "zero", "sin", "edulcorado", "edulcorada", "cabra", "oveja",
    "codorniz", "vegetal", "picante", "ahumado", "ahumada", "polvo", "molido", "molida", "granulado", "deshidratado",
    "deshidratada", "frito", "frita", "descafeinado", "cocido", "cocida", "congelado", "congelada", "ultracongelado", "ultracongelada",
    "troceado", "troceada", "caramelizada", "crujiente", "alinado", "negro", "infantil", "mini", "sorpresa", "relleno", "rellena",
];
/// A word of the ingredient right after one of these only describes the product ("sabor limón").
const FLAVOURING: [&str; 7] = ["con", "sabor", "aroma", "relleno", "rellena", "toque", "gusto"];
/// "Filetes de salmón" is salmon and "masa de hojaldre" is puff pastry: after one of these, "de"
/// does not turn the food into something else.
const FORMS_OF_A_FOOD: [&str; 14] = [
    "filete", "pechuga", "lomo", "muslo", "solomillo", "entrecot", "costilla", "chuleta", "carne", "rodaja", "taco", "diente",
    "masa", "lamina",
];
/// Words people say that product names often leave out: "carne picada" is sold as "picada".
const OMISSIBLE: [&str; 1] = ["carne"];
/// Categories (`cat1`) with nothing to cook with.
const NOT_FOOD: [&str; 7] = [
    "Limpieza y hogar",
    "Cuidado del cabello",
    "Cuidado facial y corporal",
    "Maquillaje",
    "Mascotas",
    "Bebé",
    "Fitoterapia y parafarmacia",
];
/// A match scoring less only mentions the ingredient: it is offered as an alternative, not suggested.
const SUGGESTIBLE: i32 = 70;
/// A suggestion scoring less is shown as doubtful.
const CONFIDENT: i32 = 120;

#[derive(Debug, Clone)]
struct Hint {
    words: Vec<String>,
    /// Subcategories (`cat2`) where the food is expected.
    categories: Vec<String>,
    prefer: Vec<String>,
    avoid: Vec<String>,
}

static HINTS: LazyLock<Vec<Hint>> = LazyLock::new(|| parse_hints(include_str!("hints.txt")));

fn parse_hints(text: &str) -> Vec<Hint> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| {
            let mut parts = line.split('|').map(str::trim);
            let words = significant(parts.next().unwrap_or_default());
            let categories = parts
                .next()
                .unwrap_or_default()
                .split(';')
                .map(str::trim)
                .filter(|c| !c.is_empty())
                .map(str::to_string)
                .collect();
            let (mut prefer, mut avoid) = (Vec::new(), Vec::new());
            for word in parts.next().unwrap_or_default().split_whitespace() {
                match word.split_at(1) {
                    ("+", w) => prefer.push(singular(w)),
                    ("-", w) => avoid.push(singular(w)),
                    _ => {}
                }
            }
            Hint { words, categories, prefer, avoid }
        })
        .collect()
}

fn tokens(text: &str) -> Vec<String> {
    normalize(text)
        .split(|c: char| !(c.is_alphanumeric() || c == '%'))
        .filter(|w| !w.is_empty())
        .map(singular)
        .collect()
}

/// A Spanish word in singular, or itself.
fn singular(word: &str) -> String {
    if word.chars().count() < 4 {
        return word.to_string();
    }
    if let Some(stem) = word.strip_suffix("ces").filter(|s| s.ends_with(['a', 'e', 'i', 'o', 'u'])) {
        return format!("{stem}z");
    }
    if let Some(stem) = word.strip_suffix("es").filter(|s| s.ends_with(['d', 'j', 'l', 'n', 'r', 's', 'x', 'y'])) {
        return stem.to_string();
    }
    word.strip_suffix('s').unwrap_or(word).to_string()
}

/// The words of an ingredient name that a product has to match.
fn significant(name: &str) -> Vec<String> {
    let mut words = tokens(name);
    while words.len() > 2 && words[1] == "de" && MEASURES.contains(&words[0].as_str()) {
        words.drain(..2);
    }
    let meaningful: Vec<String> = words.iter().filter(|w| !STOPWORDS.contains(&w.as_str())).cloned().collect();
    if meaningful.is_empty() { words } else { meaningful }
}

/// How an ingredient is remembered: the same for any case, accents or number ("Tomates", "tomate").
pub fn ingredient_key(name: &str) -> String {
    significant(name).join(" ")
}

/// One word of the ingredient and its synonyms.
#[derive(Debug)]
struct Word {
    forms: Vec<String>,
    /// No product has it as written, so one typing mistake is forgiven.
    unknown: bool,
}

#[derive(Debug)]
pub struct Query {
    words: Vec<Word>,
    /// What `hints.txt` says about the food the ingredient is.
    hint: Option<&'static Hint>,
    /// The ingredient is counted in pieces.
    counted: bool,
}

impl Query {
    pub fn new(name: &str, unit: &str) -> Self {
        let significant = significant(name);
        let hint = hint_for(&significant);
        let words = significant
            .into_iter()
            .map(|word| {
                let synonyms = synonyms_of(std::slice::from_ref(&word));
                let forms = std::iter::once(word).chain(synonyms.into_iter().map(singular)).collect();
                Word { forms, unknown: false }
            })
            .collect();
        Query { words, hint, counted: unit == "ud" }
    }
}

/// The most specific line about the food itself: "pan de molde" over "pan", "filetes de salmón" as
/// "salmón", but nothing about tomatoes for "salsa de tomate".
fn hint_for(words: &[String]) -> Option<&'static Hint> {
    HINTS
        .iter()
        .filter(|h| {
            let head = h.words.first().and_then(|first| words.iter().position(|w| w == first));
            h.words.iter().all(|w| words.contains(w))
                && head.is_some_and(|at| words[..at].iter().all(|w| FORMS_OF_A_FOOD.contains(&w.as_str())))
        })
        .max_by_key(|h| h.words.len())
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Product {
    pub id: Uuid,
    pub store_id: String,
    pub store_name: String,
    pub name: String,
    pub packaging: Option<String>,
    pub thumbnail: Option<String>,
    pub price: Option<f64>,
    /// The price as the catalog writes it.
    pub price_text: Option<String>,
    pub reference_price: Option<f64>,
    pub reference_format: Option<String>,
    pub unit_size: Option<f64>,
    pub size_format: Option<String>,
    pub cat1: Option<String>,
    pub cat2: Option<String>,
    #[sqlx(skip)]
    words: Vec<String>,
}

impl Product {
    fn prepare(mut self) -> Self {
        self.words = tokens(&self.name);
        self
    }
}

const PRODUCT_SELECT: &str = "select p.id, p.store_id, s.name as store_name, p.name, p.packaging, p.thumbnail,
        p.price::float8 as price, p.price::text as price_text, p.reference_price::float8 as reference_price,
        p.reference_format, p.unit_size::float8 as unit_size, p.size_format, p.cat1, p.cat2
   from products p join stores s on s.id = p.store_id
  where p.available";

/// The available products with these ids.
pub async fn products_by_id(db: &PgPool, ids: &[Uuid]) -> Result<Vec<Product>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let rows: Vec<Product> =
        sqlx::query_as(&format!("{PRODUCT_SELECT} and p.id = any($1)")).bind(ids).fetch_all(db).await?;
    Ok(rows.into_iter().map(Product::prepare).collect())
}

/// Every available product of one store, ready to be matched against many ingredients.
pub struct Catalog {
    products: Vec<Product>,
}

#[derive(Debug)]
pub struct Match<'a> {
    pub product: &'a Product,
    score: i32,
}

impl Match<'_> {
    pub fn suggestible(&self) -> bool {
        self.score >= SUGGESTIBLE
    }

    pub fn confident(&self) -> bool {
        self.score >= CONFIDENT
    }
}

impl Catalog {
    pub async fn load(db: &PgPool, store: &str) -> Result<Self, sqlx::Error> {
        let rows: Vec<Product> =
            sqlx::query_as(&format!("{PRODUCT_SELECT} and p.store_id = $1")).bind(store).fetch_all(db).await?;
        Ok(Catalog::new(rows))
    }

    fn new(products: Vec<Product>) -> Self {
        Catalog { products: products.into_iter().map(Product::prepare).collect() }
    }

    /// The products that can stand for the ingredient, best first. Among equals, the cheapest per
    /// kilo, litre or unit.
    pub fn rank(&self, mut query: Query) -> Vec<Match<'_>> {
        let found = self.search(&mut query);
        if !found.is_empty() || query.words.len() < 2 || !OMISSIBLE.contains(&query.words[0].forms[0].as_str()) {
            return found;
        }
        query.words.remove(0);
        self.search(&mut query)
    }

    fn search(&self, query: &mut Query) -> Vec<Match<'_>> {
        for word in &mut query.words {
            word.unknown = !self.products.iter().any(|p| p.words.iter().any(|w| quality(word, w) > 0));
        }
        let mut found: Vec<Match> = self
            .products
            .iter()
            .filter_map(|product| score(query, product).map(|score| Match { product, score }))
            .collect();
        let cost = |p: &Product| p.reference_price.unwrap_or(f64::MAX);
        found.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| cost(a.product).total_cmp(&cost(b.product)))
                .then_with(|| a.product.name.cmp(&b.product.name))
                .then_with(|| a.product.id.cmp(&b.product.id))
        });
        found
    }

    /// The best of `favorites` among the ranked matches, as long as it is about as good as the
    /// best one: a favorite that only mentions the ingredient does not win.
    pub fn favorite<'a>(ranked: &'a [Match<'a>], favorites: &std::collections::HashSet<Uuid>) -> Option<&'a Match<'a>> {
        let best = ranked.first()?.score;
        ranked
            .iter()
            .take_while(|m| m.score >= best - 30 && m.suggestible())
            .find(|m| favorites.contains(&m.product.id))
    }
}

/// 2: the product word is the ingredient word (or a synonym); 1: it starts like it, or is one
/// mistake away from a word found nowhere; 0: unrelated.
fn quality(word: &Word, candidate: &str) -> u8 {
    if word.forms.iter().any(|f| f == candidate) {
        2
    } else if word.forms.iter().any(|f| f.len() >= 4 && candidate.starts_with(f.as_str()))
        || (word.unknown && word.forms[0].len() >= 5 && one_mistake(&word.forms[0], candidate))
    {
        1
    } else {
        0
    }
}

/// One swapped, missing, wrong or extra letter.
fn one_mistake(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let same = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[same..], &b[same..]);
    match (a, b) {
        ([x, y, rest_a @ ..], [u, v, rest_b @ ..]) if x == v && y == u && rest_a == rest_b => true,
        _ => {
            (!a.is_empty() && &a[1..] == b)
                || (!b.is_empty() && a == &b[1..])
                || (!a.is_empty() && !b.is_empty() && a[1..] == b[1..])
        }
    }
}

fn score(query: &Query, product: &Product) -> Option<i32> {
    if query.words.is_empty() || product.cat1.as_deref().is_some_and(|c| NOT_FOOD.contains(&c)) {
        return None;
    }
    let names = &product.words;
    let mut positions: Vec<usize> = Vec::with_capacity(query.words.len());
    let mut score = 100;
    for word in &query.words {
        let (position, quality) = (0..names.len())
            .filter(|i| !positions.contains(i))
            .map(|i| (i, quality(word, &names[i])))
            .filter(|(_, q)| *q > 0)
            // The first exact occurrence, else the first of any kind.
            .max_by_key(|(i, q)| (*q, usize::MAX - i))?;
        if quality == 1 {
            score -= 15;
        }
        positions.push(position);
    }
    let asked = |w: &str| query.words.iter().any(|q| q.forms.iter().any(|f| f == w));

    // Spanish names start with what the product is: "Leche entera", but "Salsa de ajo".
    let head = positions[0];
    score += match head.checked_sub(1).map(|i| names[i].as_str()) {
        None => 40,
        Some(w) if FLAVOURING.contains(&w) => -60,
        Some("de") if head >= 2 && FORMS_OF_A_FOOD.contains(&names[head - 2].as_str()) => -10,
        Some("de" | "al" | "a") => -45,
        Some(_) => -(10 + 3 * head as i32).min(25),
    };
    if positions.iter().skip(1).any(|p| *p > 0 && matches!(names[*p - 1].as_str(), "sabor" | "aroma")) {
        score -= 15;
    }
    if positions.windows(2).all(|w| w[0] < w[1] && names[w[0] + 1..w[1]].iter().all(|n| STOPWORDS.contains(&n.as_str()))) {
        score += 12;
    }

    let others = || names.iter().enumerate().filter(|(i, _)| !positions.contains(i)).map(|(_, w)| w.as_str());
    if others().any(|w| w == "con") && !asked("con") {
        score -= 12;
    }
    if others().any(|w| w == "y") {
        score -= 6;
    }
    let extra = others()
        .filter(|w| !STOPWORDS.contains(w) && !NOISE.contains(w) && !w.starts_with(|c: char| c.is_ascii_digit()))
        .count() as i32;
    score -= (3 * extra).min(24);
    let variants = others().filter(|w| VARIANTS.contains(w)).count() as i32;
    score -= (9 * variants).min(27);
    if names.iter().any(|w| w == "hacendado" || w == "consum") {
        score += 3;
    }

    let category = product.cat2.as_deref().unwrap_or_default();
    match query.hint {
        Some(hint) if !hint.categories.is_empty() => {
            score += if hint.categories.iter().any(|c| c == category) { 50 } else { category_penalty(product) - 10 };
        }
        _ => score += category_penalty(product),
    }
    if let Some(hint) = query.hint {
        score += 10 * others().filter(|w| hint.prefer.iter().any(|p| p == w)).count() as i32;
        score -= 35 * others().filter(|w| hint.avoid.iter().any(|a| a == w) && !asked(w)).count() as i32;
    }

    // Family-size packs are rarely what one recipe wants, however cheap per kilo.
    if packages::is_bulk(product) {
        score -= 8;
    }
    if query.counted && packages::countable(product) {
        score += 6;
    }
    Some(score)
}

/// How unlikely a product of this category is to be a recipe ingredient.
fn category_penalty(product: &Product) -> i32 {
    if matches!(product.cat2.as_deref(), Some("Velas y decoración" | "Chicles y caramelos" | "Golosinas")) {
        return -60;
    }
    match product.cat1.as_deref().unwrap_or_default() {
        "Fruta y verdura" | "Carne" => 8,
        "Pizzas y platos preparados" => -35,
        "Aperitivos" | "Bodega" | "Agua y refrescos" | "Zumos" => -12,
        "Congelados" | "Cereales y galletas" | "Postres y yogures" => -8,
        "Conservas, caldos y cremas" => -4,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn product(name: &str, cat1: &str, cat2: &str) -> Product {
        Product {
            id: Uuid::new_v4(),
            store_id: "mercadona".into(),
            store_name: "Mercadona".into(),
            name: name.into(),
            packaging: None,
            thumbnail: None,
            price: Some(1.0),
            price_text: Some("1.00".into()),
            reference_price: Some(1.0),
            reference_format: Some("kg".into()),
            unit_size: Some(1.0),
            size_format: Some("kg".into()),
            cat1: Some(cat1.into()),
            cat2: Some(cat2.into()),
            words: vec![],
        }
    }

    fn catalog() -> Catalog {
        let dairy = "Huevos, leche y mantequilla";
        Catalog::new(vec![
            product("Chocolate con leche Hacendado", "Azúcar, caramelos y chocolate", "Chocolate"),
            product("Leche corporal hidratante", "Cuidado facial y corporal", "Cuidado corporal"),
            product("Arroz con leche", "Postres y yogures", "Flan y natillas"),
            product("Leche entera Hacendado", dairy, "Leche y bebidas vegetales"),
            product("Salsa de ajo Hacendado", "Aceite, especias y salsas", "Otras salsas"),
            product("Ajos morados", "Fruta y verdura", "Verdura"),
            product("Ajo molido Hacendado", "Aceite, especias y salsas", "Especias"),
            product("Tomates pera", "Fruta y verdura", "Verdura"),
        ])
    }

    fn ranked(name: &str) -> Vec<String> {
        catalog().rank(Query::new(name, "g")).iter().map(|m| m.product.name.clone()).collect()
    }

    #[test]
    fn keys_ignore_case_accents_number_and_measures() {
        assert_eq!(ingredient_key("Arroz"), ingredient_key(" arroz "));
        assert_eq!(ingredient_key("Limones"), "limon");
        assert_eq!(ingredient_key("TOMATES"), "tomate");
        assert_eq!(ingredient_key("nueces"), "nuez");
        assert_eq!(ingredient_key("dientes de ajo"), "ajo");
        assert_eq!(ingredient_key("Aceite de oliva"), "aceite oliva");
        assert_eq!(ingredient_key("de"), "de");
    }

    #[test]
    fn the_basic_food_beats_what_mentions_it() {
        assert_eq!(ranked("leche")[0], "Leche entera Hacendado");
        assert!(!ranked("leche").contains(&"Leche corporal hidratante".to_string()));
        assert_eq!(ranked("ajo")[0], "Ajos morados");
        assert_eq!(ranked("dientes de ajo")[0], "Ajos morados");
        assert_eq!(ranked("ajo molido")[0], "Ajo molido Hacendado");
        assert_eq!(ranked("salsa de ajo"), ["Salsa de ajo Hacendado"]);
    }

    #[test]
    fn a_mere_mention_is_not_suggested() {
        let catalog = Catalog::new(vec![product("Pouch de mango y leche de coco", "Zumos", "Fruta variada")]);
        let matches = catalog.rank(Query::new("leche de coco", "ml"));
        assert_eq!(matches.len(), 1);
        assert!(!matches[0].suggestible());
    }

    #[test]
    fn cuts_are_the_food_and_generic_words_can_be_missing() {
        let meat = "Carne";
        let catalog = Catalog::new(vec![
            product("Caldo de salmón", "Conservas, caldos y cremas", "Sopa y caldo"),
            product("Filetes de salmón", "Marisco y pescado", "Pescado fresco"),
            product("Preparado picada de vacuno", meat, "Hamburguesas y picadas"),
        ]);
        let first = |name: &str| catalog.rank(Query::new(name, "g")).first().map(|m| m.product.name.clone());
        assert_eq!(first("salmón").as_deref(), Some("Filetes de salmón"));
        assert_eq!(first("carne picada").as_deref(), Some("Preparado picada de vacuno"));
        assert_eq!(first("ternera picada").as_deref(), Some("Preparado picada de vacuno"));
        assert_eq!(first("carne de membrillo"), None);
    }

    #[test]
    fn needs_every_word_and_forgives_a_typo() {
        assert!(ranked("leche de almendra").is_empty());
        assert!(ranked("kriptonita").is_empty());
        assert_eq!(ranked("tomatte")[0], "Tomates pera");
        assert!(ranked("").is_empty());
    }

    #[test]
    fn a_favorite_wins_only_among_comparable_matches() {
        let catalog = catalog();
        let matches = catalog.rank(Query::new("leche", "l"));
        let id = |name: &str| matches.iter().find(|m| m.product.name == name).unwrap().product.id;
        let chocolate = [id("Chocolate con leche Hacendado")].into();
        assert!(Catalog::favorite(&matches, &chocolate).is_none());
        let milk = [id("Leche entera Hacendado")].into();
        assert_eq!(Catalog::favorite(&matches, &milk).unwrap().product.name, "Leche entera Hacendado");
    }

    #[test]
    fn one_typing_mistake() {
        for typo in ["tomtae", "tomae", "tomatte", "tomaxe"] {
            assert!(one_mistake(typo, "tomate"), "{typo}");
        }
        assert!(!one_mistake("patata", "tomate"));
        assert!(!one_mistake("tomate", "tomate"));
    }

    #[test]
    fn a_hint_is_about_the_food_itself() {
        let about = |name: &str| hint_for(&significant(name)).map(|h| h.words.join(" "));
        assert_eq!(about("tomates pera").as_deref(), Some("tomate"));
        assert_eq!(about("pan de molde").as_deref(), Some("pan molde"));
        assert_eq!(about("filetes de salmón").as_deref(), Some("salmon"));
        assert_eq!(about("salsa de tomate"), None);
    }

    #[test]
    fn hints_name_real_categories() {
        assert!(!HINTS.is_empty());
        assert!(HINTS.iter().all(|h| !h.words.is_empty() && !h.categories.is_empty()));
    }
}
