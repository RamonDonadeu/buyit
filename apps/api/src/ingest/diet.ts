import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';

/*
 * Simple, explainable diet rules (by category and product name). They only remove products that ARE
 * or clearly CONTAIN meat/fish (vegetarian) or any animal product (vegan). They do not look at
 * ingredients lists, by-products or traces. Names are matched lowercase and without accents.
 */

/** Not food (or food for pets): diet rules never hide these ("leche corporal", cat food with chicken…). */
export const NON_FOOD_CAT1 = [
  'Cuidado del cabello',
  'Cuidado facial y corporal',
  'Fitoterapia y parafarmacia',
  'Limpieza y hogar',
  'Maquillaje',
];

/**
 * Pet food is exempt too, but only when the name says so: a store category mapped to "Mascotas" by
 * mistake must not let human food (e.g. frozen chicken) skip the filter.
 */
const PET_WORDS = `\\m(gatos?|gatitos?|perros?|cachorros?|felinos?|caninos?|mascotas?|pajaros?|aves exoticas|roedores|hamster|conejos? enanos?|peces|tortugas?)\\M`;

/** Shared-tree categories that are meat or fish. */
export const MEAT_FISH_CAT1 = ['Carne', 'Marisco y pescado'];
export const MEAT_FISH_CAT2 = [
  'Aves y jamón cocido',
  'Bacón y salchichas',
  'Chopped y mortadela',
  'Embutido curado',
  'Jamón serrano',
  'Paté y sobrasada',
  'Atún y otras conservas de pescado',
  'Berberechos y mejillones',
  // Congelados › Carne / Pescado
  'Carne',
  'Pescado',
];

/** Words in a product name that mean meat or fish (whole words, optional plural). */
export const MEAT_FISH_WORDS = [
  'carnes?', 'pollos?', 'pechugas?', 'muslos?', 'alitas?', 'pavos?', 'patos?', 'codornices', 'codorniz',
  'cerdos?', 'ternera', 'vacuno', 'buey', 'cordero', 'conejo', 'jabali', 'ciervo', 'solomillos?', 'lomos?',
  'costillas?', 'chuletas?', 'entrecot', 'albondigas?', 'kebab', 'nuggets?', 'hamburguesas?',
  'jamon', 'jamoncitos?', 'lacon', 'cecina', 'chorizos?', 'salchichon', 'salchichas?', 'fuet', 'longanizas?',
  'butifarras?', 'morcillas?', 'sobrasada', 'mortadela', 'chopped', 'bacon', 'beicon', 'panceta', 'foie',
  'pates?', 'carpaccio', 'gelatinas?',
  'pescados?', 'mariscos?', 'atun', 'bonito', 'salmon', 'merluza', 'pescadilla', 'bacalao', 'rape', 'lubina',
  'trucha', 'emperador', 'sardinas?', 'sardinillas', 'caballa', 'anchoas?', 'boquerones', 'boqueron',
  'gambas?', 'langostinos?', 'calamares', 'calamar', 'pulpo', 'sepia', 'chipirones', 'mejillones', 'mejillon',
  'almejas?', 'berberechos?', 'navajas?', 'surimi', 'gulas?', 'huevas', 'caviar',
];

/** Words that mean dairy, egg or honey (animal products a vegan avoids). */
export const ANIMAL_PRODUCT_WORDS = [
  'leches?', 'chocoleche', 'lechera', 'lacteos?', 'quesos?', 'quesitos?', 'yogures', 'yogur', 'kefir', 'nata', 'mantequilla', 'cuajada',
  'requeson', 'mozzarella', 'parmesano', 'cheddar', 'gouda', 'emmental', 'brie', 'burrata', 'ricotta',
  'mascarpone', 'natillas', 'flan(es)?', 'helados?', 'huevos?', 'miel', 'caseina',
];

/** Categories that are dairy/egg by nature (plant-based items inside are rescued by name). */
export const ANIMAL_PRODUCT_CAT2 = [
  'Queso curado, semicurado y tierno',
  'Queso lonchas, rallado y en porciones',
  'Queso untable, fresco y especialidades',
  'Huevos',
  'Leche y bebidas vegetales',
  'Bífidus',
  'Flan y natillas',
  'Yogures desnatados',
  'Yogures griegos',
  'Yogures líquidos',
  'Yogures naturales y sabores',
  'Yogures y postres infantiles',
];

/** The product says it is plant-based: keep it even if its category or a word above says otherwise. */
const PLANT_BASED = `\\m(vegetal(es)?|vegan[oa]s?|veggie|tofu|seitan|heura|texturizad[oa])\\M`;
/** …but "en aceite vegetal" / "grasa vegetal" describe an ingredient, not the product. */
const PLANT_BASED_FALSE_FRIENDS = `(aceites?|grasas?) vegetal`;
/**
 * Plant drinks and desserts that live among dairy ("Bebida de avena", "Leche de coco", "Postre de soja").
 * The plant word must come right after (optionally "vegetal" / "de"): "Chocolate con leche y almendras"
 * is milk chocolate, not almond milk.
 */
const PLANT_DAIRY_ALTERNATIVE =
  `\\m(bebidas?( vegetal(es)?)? (de |a base de )?|(leches?|yogur(es)?|postres?|natas?|quesos?)( vegetal(es)?)? (de |a base de ))` +
  `(avena|soja|almendras?|arroz|coco|avellanas?|anacardos?|espelta|guisantes?)\\M`;

const words = (list: string[]) => `\\m(${list.join('|')})\\M`;
const inList = (col: ReturnType<typeof sql.raw>, list: string[]) =>
  sql`${col} in (${sql.join(
    list.map((v) => sql`${v}`),
    sql`, `,
  )})`;

/** Recomputes not_vegetarian / not_vegan for every product. */
export async function refreshDiet(db: Db, log: (m: string) => void = console.log) {
  const name = sql.raw(`f_unaccent(lower(name))`);
  const cat1 = sql.raw('cat1');
  const cat2 = sql.raw('cat2');
  const plantBased = sql`(${name} ~ ${PLANT_BASED} and ${name} !~ ${PLANT_BASED_FALSE_FRIENDS})`;
  const plantAlternative = sql`(${name} ~ ${PLANT_DAIRY_ALTERNATIVE} or ${cat2} = 'Postres de soja')`;

  const meatFish = sql`(${inList(cat1, MEAT_FISH_CAT1)} or ${inList(cat2, MEAT_FISH_CAT2)} or ${name} ~ ${words(MEAT_FISH_WORDS)})`;
  const animal = sql`(${inList(cat2, ANIMAL_PRODUCT_CAT2)} or ${name} ~ ${words(ANIMAL_PRODUCT_WORDS)})`;

  const food = sql`((${cat1} is null or not ${inList(cat1, NON_FOOD_CAT1)}) and not (${cat1} = 'Mascotas' and ${name} ~ ${PET_WORDS}))`;
  await db.execute(sql`
    update products set
      not_vegetarian = coalesce(${food} and ${meatFish} and not ${plantBased}, false),
      not_vegan = coalesce(
        ${food} and ((${meatFish} and not ${plantBased}) or (${animal} and not ${plantBased} and not ${plantAlternative})),
        false)
  `);
  log('[diet] vegetarian/vegan flags refreshed');
}
