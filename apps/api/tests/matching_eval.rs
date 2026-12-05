//! How good the ingredient matching is on common ingredients, per supermarket.
//! Needs Postgres (DATABASE_URL) with the catalog ingested (`listacompra-api ingest all`).
//! `cargo test --test matching_eval -- --nocapture` prints the figures and the failures.

mod common;

use listacompra_api::matching::{Catalog, Query};
use regex::Regex;
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

/// First suggestion plus the alternatives offered next to it.
const OFFERED: usize = 9;
const MIN_FIRST: f64 = 0.80;
const MIN_OFFERED: f64 = 0.95;

/// An ingredient and what counts as a right product for it, on the name without accents in lower
/// case: it has to match `accept`, not `reject`, and be in one of `categories` (any when empty).
struct Case {
    ingredient: &'static str,
    unit: &'static str,
    accept: &'static str,
    reject: &'static str,
    categories: &'static [&'static str],
}

const fn case(
    ingredient: &'static str,
    unit: &'static str,
    accept: &'static str,
    reject: &'static str,
    categories: &'static [&'static str],
) -> Case {
    Case { ingredient, unit, accept, reject, categories }
}

const VEGETABLES: &[&str] = &["Verdura"];
const FRUIT: &[&str] = &["Fruta"];
const SPICES: &[&str] = &["Especias"];
const PROCESSED: &str = r"polvo|molid|granulad|deshidratad|frit|caramel|crujiente|alinad|negro|salsa|crema|sabor";

#[rustfmt::skip]
const CASES: &[Case] = &[
    case("arroz", "g", r"^arroz\b", r"vaso|con leche|tortita|bebida|cocido|delicias", &["Arroz"]),
    case("huevos", "ud", r"^huevos?\b", r"cocido|codorniz|chocolate|sorpresa|hilado", &["Huevos"]),
    case("leche", "l", r"^leche\b", r"coco|condensada|evaporada|polvo|corporal|almendra|avena|soja|chocolate|merengada|infantil|crecimiento", &["Leche y bebidas vegetales"]),
    case("aceite de oliva", "ml", r"^aceite .*oliva", r"corporal|atun|girasol", &["Aceite, vinagre y sal"]),
    case("sal", "al gusto", r"^sal\b", r"salsa|vinagre|sales de|ajo|hierbas|especias", &["Aceite, vinagre y sal", "Especias"]),
    case("azúcar", "g", r"^azucar\b", r"glas|vainill|avainill", &["Azúcar y edulcorante"]),
    case("harina", "g", r"^harina\b", r"maiz|garbanzo|arroz|freir|rebozar|tempura|almendra|centeno|avena", &["Harina y preparado repostería"]),
    case("ajo", "ud", r"^ajos?\b", PROCESSED, VEGETABLES),
    case("dientes de ajo", "ud", r"^ajos?\b", PROCESSED, VEGETABLES),
    case("cebolla", "ud", r"^cebollas?\b", PROCESSED, VEGETABLES),
    case("tomates", "ud", r"^tomates?\b", r"frito|triturado|seco|salsa|concentrado|natural pelado", VEGETABLES),
    case("patatas", "g", r"^patatas?\b", r"fritas|chips|paja|sabor|prefritas", VEGETABLES),
    case("zanahorias", "ud", r"^zanahorias?\b", r"zumo|crema", VEGETABLES),
    case("pimiento rojo", "ud", r"^pimientos? .*rojo", r"asado|tira|conserva|molid", VEGETABLES),
    case("pimiento verde", "ud", r"^pimientos? .*verde", r"asado|frito|conserva", VEGETABLES),
    case("calabacín", "ud", r"^calabacin", r"crema", VEGETABLES),
    case("berenjena", "ud", r"^berenjenas?\b", r"rellena|alinad", VEGETABLES),
    case("lechuga", "ud", r"lechuga|cogollo", r"salsa", &[]),
    case("pepino", "ud", r"^pepinos?\b", r"encurtido|pepinillo", VEGETABLES),
    case("limón", "ud", r"^limon(es)?\b", r"zumo|sabor", FRUIT),
    case("plátanos", "ud", r"^(platanos?|bananas?)\b", r"chips|deshidratad", FRUIT),
    case("manzanas", "ud", r"^manzanas?\b", r"zumo|compota|asada", FRUIT),
    case("naranjas", "ud", r"^naranjas?\b", r"zumo|confitada", FRUIT),
    case("pechuga de pollo", "g", r"pechuga.*pollo", r"empanad|fiambre|lonchas|cocida|nugget", &["Aves y pollo"]),
    case("muslos de pollo", "ud", r"muslos?.*pollo|pollo.*muslo", r"empanad|asado", &["Aves y pollo", "Pollo", "Carne"]),
    case("carne picada", "g", r"picad", r"lata|salsa", &["Hamburguesas y picadas"]),
    case("lomo de cerdo", "g", r"lomo.*cerdo|cerdo.*lomo|cinta de lomo", r"embuchado|empanad", &["Cerdo"]),
    case("ternera", "g", r"ternera|vacuno|anojo", r"caldo|potito|hamburguesa|hueso", &["Vacuno"]),
    case("salmón", "g", r"salmon", r"ahumado|paté|pate|salsa|sushi", &["Pescado fresco", "Pescado congelado", "Pescado"]),
    case("merluza", "g", r"merluza", r"empanad|rebozad|varitas|croqueta", &["Pescado fresco", "Pescado congelado", "Pescado"]),
    case("gambas", "g", r"gambas?|gambon|langostino", r"rebozad|salsa|patatas|sabor", &["Marisco", "Pescado", "Pescado congelado"]),
    case("atún", "g", r"^atun\b", r"empanad|pate|salsa", &["Atún y otras conservas de pescado", "Pescado fresco", "Pescado congelado"]),
    case("jamón serrano", "g", r"jamon", r"cocido|york|croqueta|patatas|sabor", &["Jamón serrano"]),
    case("jamón cocido", "g", r"jamon.*cocido|cocido.*jamon|jamon york", r"croqueta|pizza", &["Aves y jamón cocido"]),
    case("queso rallado", "g", r"queso.*rallado|rallado.*queso|rallado", r"pan", &["Queso lonchas, rallado y en porciones"]),
    case("queso", "g", r"^queso\b", r"tarta|salsa", &["Queso curado, semicurado y tierno", "Queso lonchas, rallado y en porciones", "Queso untable, fresco y especialidades"]),
    case("mantequilla", "g", r"^mantequilla\b", r"cacahuete|galleta", &["Mantequilla y margarina"]),
    case("nata para cocinar", "ml", r"nata.*cocinar|nata.*cocina|crema.*cocinar", r"montada|spray", &[]),
    case("yogur natural", "ud", r"^yogur.*natural", r"sabor|trozos|bebible|liquido", &["Yogures naturales y sabores", "Yogures desnatados", "Yogures griegos"]),
    case("pan", "g", r"^(pan|barra|hogaza|baguette|chapata)\b", r"rallado|tostado|molde|hamburguesa|leche", &["Pan de horno"]),
    case("pan de molde", "ud", r"pan de molde|molde", r"sin corteza para sushi", &["Pan de molde y otras especialidades"]),
    case("macarrones", "g", r"^macarron", r"queso|bolonesa|preparado", &["Pasta y fideos"]),
    case("espaguetis", "g", r"^(espagueti|spaghetti)", r"bolonesa|carbonara|salsa", &["Pasta y fideos"]),
    case("lentejas", "g", r"^lentejas?\b", r"riojana|chorizo|guisad|estofad", &["Legumbres"]),
    case("garbanzos", "g", r"^garbanzos?\b", r"espinacas|guisad|callos|hummus", &["Legumbres"]),
    case("alubias", "g", r"^(alubias?|judias?)\b", r"guisad|fabada|chorizo|verde", &["Legumbres"]),
    case("tomate frito", "g", r"tomate.*frito|frito.*tomate", r"atun|pizza", &["Tomate"]),
    case("caldo de pollo", "l", r"caldo.*pollo", r"sopa con", &["Sopa y caldo"]),
    case("vinagre", "ml", r"^vinagre\b", r"limpieza", &["Aceite, vinagre y sal"]),
    case("pimienta negra", "pizca", r"^pimienta negra", r"salsa|queso", SPICES),
    case("pimentón", "cucharadita", r"^pimenton", r"patatas|chorizo", SPICES),
    case("orégano", "cucharadita", r"^oregano", r"salsa", SPICES),
    case("perejil", "al gusto", r"perejil", r"salsa|ajo y", &["Especias", "Verdura"]),
    case("mayonesa", "cucharada", r"^(mayonesa|mahonesa)\b", r"sabor|ensalad", &["Mayonesa, ketchup y mostaza"]),
    case("miel", "cucharada", r"^miel\b", r"mostaza|cereales", &["Mermelada y miel"]),
    case("chocolate", "g", r"chocolate", r"galleta|helado|leche con|batido|cereales|huevo", &["Chocolate"]),
    case("cacao en polvo", "g", r"cacao", r"galleta|crema de", &["Cacao soluble y chocolate a la taza"]),
    case("café", "g", r"^cafe\b", r"leche|licor|helado", &["Café molido y en grano", "Café cápsula y monodosis", "Café soluble y otras bebidas"]),
    case("avena", "g", r"avena", r"bebida|galleta|yogur", &["Cereales"]),
    case("levadura", "g", r"levadura", r"cerveza", &["Harina y preparado repostería"]),
    case("champiñones", "g", r"^champinon", r"crema|salsa|ajillo", VEGETABLES),
    case("espinacas", "g", r"^espinacas?\b", r"crema|empanadilla|garbanzos", &["Verdura", "Fruta y verdura", "Lechuga y ensalada preparada"]),
    case("guisantes", "g", r"^guisantes?\b", r"jamon|snack", &["Conservas de verdura y frutas", "Fruta y verdura", "Legumbres", "Verdura"]),
    case("mozzarella", "g", r"mozzarella", r"pizza|empanad|palitos", &["Queso untable, fresco y especialidades", "Queso lonchas, rallado y en porciones"]),
    case("aguacate", "ud", r"^aguacates?\b", r"salsa|guacamole|aceite", &["Fruta", "Verdura"]),
    // Out of season some stores only have them frozen, which will do.
    case("fresas", "g", r"^(fresas?|freson)", r"sabor|mermelada|golosina|relleno|haribo", &["Fruta", "Fruta y verdura"]),
    case("vino blanco", "ml", r"vino.*blanco|blanco", r"vinagre", &["Vino blanco"]),
    // Both stores sell it under another name ("jugo de coco", "preparado de coco"): a known miss.
    case("leche de coco", "ml", r"leche de coco|(jugo|preparado) de coco", r"mango|pina|fruta|yogur|chocolate", &[]),
    case("salsa de soja", "cucharada", r"salsa.*soja", r"yakisoba", &["Otras salsas"]),
];

/// Ingredients without a line of their own in hints.txt, never used to tune the matching: their
/// figures show how it does with whatever else people type. They are reported, not required.
#[rustfmt::skip]
const UNSEEN: &[Case] = &[
    case("alcachofas", "ud", r"alcachofa", r"salsa|pizza", &[]),
    case("coliflor", "ud", r"^coliflor", r"crema", &[]),
    case("melón", "ud", r"^melon", r"sabor|zumo", FRUIT),
    case("ciruelas", "ud", r"^ciruelas?\b", r"pure", &[]),
    case("costillas de cerdo", "g", r"costilla", r"salsa|sabor", &["Cerdo"]),
    case("solomillo de ternera", "g", r"solomillo", r"cerdo|pollo", &["Vacuno"]),
    case("conejo", "g", r"conejo", r"pate|comida", &["Conejo y cordero"]),
    case("bacalao", "g", r"bacalao", r"croqueta|bunuelo", &[]),
    case("mejillones", "g", r"mejillon", r"sabor|patatas", &[]),
    case("calamares", "g", r"calamar", r"romana|rebozad", &[]),
    case("salchichas", "ud", r"^salchichas?\b", r"perro|gato", &[]),
    case("chorizo", "g", r"^chorizo", r"sabor", &[]),
    case("leche condensada", "g", r"leche condensada", r"", &[]),
    case("hojaldre", "ud", r"hojaldre", r"palmera|relleno", &[]),
    case("tofu", "g", r"^tofu\b", r"", &[]),
    case("quinoa", "g", r"quinoa", r"galleta|bebida|barrita", &[]),
    case("aceitunas negras", "g", r"aceitunas?.*negra", r"", &[]),
    case("vinagre balsámico", "ml", r"vinagre.*(balsamico|modena)|balsamico", r"patatas", &[]),
    case("cerveza", "ml", r"^cerveza", r"limon|sin alcohol|0,0", &[]),
    case("gelatina", "g", r"gelatina", r"golosina", &[]),
];

fn normalize(s: &str) -> String {
    s.nfd().filter(|c| !is_combining_mark(*c)).collect::<String>().to_lowercase()
}

/// Share of cases whose first suggestion, and any offered one, is right; prints the misses.
fn evaluate(label: &str, catalog: &Catalog, cases: &[Case]) -> (f64, f64) {
    let (mut first, mut offered) = (0, 0);
    for case in cases {
        let accept = Regex::new(case.accept).unwrap();
        let reject = (!case.reject.is_empty()).then(|| Regex::new(case.reject).unwrap());
        let matches = catalog.rank(Query::new(case.ingredient, case.unit));
        let right: Vec<bool> = matches
            .iter()
            .take(OFFERED)
            .map(|m| {
                let name = normalize(&m.product.name);
                let category = m.product.cat2.as_deref().unwrap_or_default();
                accept.is_match(&name)
                    && !reject.as_ref().is_some_and(|r| r.is_match(&name))
                    && (case.categories.is_empty() || case.categories.contains(&category))
            })
            .collect();
        let suggested = matches.first().is_some_and(|m| m.suggestible()) && right.first() == Some(&true);
        first += usize::from(suggested);
        offered += usize::from(right.contains(&true));
        let best = matches.first().filter(|m| m.suggestible()).map_or("(none)", |m| m.product.name.as_str());
        println!("  {label} {} -> {best}", case.ingredient);
        if !suggested {
            let shown: Vec<String> = matches
                .iter()
                .take(3)
                .map(|m| format!("{} [{}]", m.product.name, m.product.cat2.as_deref().unwrap_or("-")))
                .collect();
            let note = if right.contains(&true) { "not first" } else { "MISSING" };
            println!("  {label} {note}: {} -> {}", case.ingredient, shown.join(" | "));
        }
    }
    let share = |n: usize| n as f64 / cases.len() as f64;
    println!("{label}: first {first}/{} ({:.0}%), offered {offered}/{} ({:.0}%)", cases.len(), 100.0 * share(first), cases.len(), 100.0 * share(offered));
    (share(first), share(offered))
}

#[tokio::test]
async fn suggests_the_right_product_for_common_ingredients() {
    let db = common::pool().await;
    let mut results = Vec::new();
    for store in ["mercadona", "consum"] {
        let catalog = Catalog::load(&db, store).await.unwrap();
        results.push((store, evaluate(store, &catalog, CASES)));
        evaluate(&format!("{store} (unseen)"), &catalog, UNSEEN);
    }
    for (store, (first, offered)) in results {
        assert!(first >= MIN_FIRST, "{store}: first suggestion right for {:.0}%", 100.0 * first);
        assert!(offered >= MIN_OFFERED, "{store}: a right product offered for {:.0}%", 100.0 * offered);
    }
}
