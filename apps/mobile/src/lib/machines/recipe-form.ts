/**
 * The recipe editor: the draft being typed (pure edits and validation) and the state of saving it.
 *
 *   editing ──SUBMIT──▶ saving ──SAVED──▶ saved
 *      ▲                  └──FAILED──▶ failed ──SUBMIT──▶ saving      (the draft is never touched)
 *
 * The photo is sent after the rest of the recipe: "photo" and "photoRejected" mean the recipe is
 * saved and only its photo is not.
 */
export const UNITS = ['g', 'kg', 'ml', 'l', 'ud', 'cucharada', 'cucharadita', 'pizca', 'al gusto'] as const;
export type Unit = (typeof UNITS)[number];

export const TAGS = ['Desayuno', 'Comida', 'Cena', 'Postre', 'Vegetariana', 'Vegana', 'Rápida'] as const;

export const MAX_SERVINGS = 50;

export interface Ingredient {
  name: string;
  quantity: number | null;
  unit: Unit;
}

export interface RecipeInput {
  name: string;
  servings: number;
  steps: string;
  prepMinutes?: number;
  tags: string[];
  ingredients: { name: string; unit: Unit; quantity?: number }[];
}

export interface IngredientDraft {
  key: string;
  name: string;
  quantity: string;
  unit: Unit;
}

export interface RecipeDraft {
  name: string;
  servings: number;
  steps: string;
  prepMinutes: string;
  tags: string[];
  ingredients: IngredientDraft[];
}

export interface DraftErrors {
  name?: string;
  prepMinutes?: string;
  /** By ingredient key. */
  ingredients: Record<string, string>;
}

let keys = 0;
export const newIngredient = (unit: Unit = 'g'): IngredientDraft => ({ key: `i${++keys}`, name: '', quantity: '', unit });

/** "1,5" or "1.5" → 1.5; empty → null; anything else, or out of range → "invalid". */
export function parseQuantity(text: string): number | null | 'invalid' {
  const t = text.trim().replace(',', '.');
  if (!t) return null;
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return 'invalid';
  const n = Math.round(Number(t) * 1000) / 1000;
  return n >= 0.001 && n <= 100000 ? n : 'invalid';
}

const numberText = (n: number) => String(n).replace('.', ',');

const PLURAL: Partial<Record<Unit, string>> = { cucharada: 'cucharadas', cucharadita: 'cucharaditas', pizca: 'pizcas' };

/** "300 g", "2 cucharadas", "al gusto"; empty when there is nothing to say. */
export function formatQuantity(quantity: number | null, unit: Unit): string {
  if (unit === 'al gusto') return unit;
  if (quantity === null) return '';
  return `${numberText(quantity)} ${quantity > 1 ? (PLURAL[unit] ?? unit) : unit}`;
}

export function draftOf(recipe: (Omit<RecipeInput, 'ingredients' | 'prepMinutes'> & { prepMinutes: number | null; ingredients: Ingredient[] }) | null, defaultServings: number): RecipeDraft {
  if (!recipe) return { name: '', servings: defaultServings, steps: '', prepMinutes: '', tags: [], ingredients: [] };
  return {
    name: recipe.name,
    servings: recipe.servings,
    steps: recipe.steps,
    prepMinutes: recipe.prepMinutes === null ? '' : String(recipe.prepMinutes),
    tags: [...recipe.tags],
    ingredients: recipe.ingredients.map((i) => ({
      ...newIngredient(i.unit),
      name: i.name,
      quantity: i.quantity === null ? '' : numberText(i.quantity),
    })),
  };
}

const comparable = (d: RecipeDraft) =>
  JSON.stringify({ ...d, tags: [...d.tags].sort(), ingredients: d.ingredients.map(({ key: _, ...i }) => i) });

export const isDirty = (original: RecipeDraft, current: RecipeDraft) => comparable(original) !== comparable(current);

export function updateIngredient(d: RecipeDraft, key: string, change: Partial<Omit<IngredientDraft, 'key'>>): RecipeDraft {
  return { ...d, ingredients: d.ingredients.map((i) => (i.key === key ? { ...i, ...change } : i)) };
}

export const removeIngredient = (d: RecipeDraft, key: string): RecipeDraft => ({
  ...d,
  ingredients: d.ingredients.filter((i) => i.key !== key),
});

/** Moves an ingredient one place up (-1) or down (1); a no-op at the ends. */
export function moveIngredient(d: RecipeDraft, key: string, by: -1 | 1): RecipeDraft {
  const from = d.ingredients.findIndex((i) => i.key === key);
  const to = from + by;
  if (from < 0 || to < 0 || to >= d.ingredients.length) return d;
  const ingredients = [...d.ingredients];
  [ingredients[from], ingredients[to]] = [ingredients[to], ingredients[from]];
  return { ...d, ingredients };
}

export const toggleTag = (d: RecipeDraft, tag: string): RecipeDraft => ({
  ...d,
  tags: d.tags.includes(tag) ? d.tags.filter((t) => t !== tag) : [...d.tags, tag],
});

/** The request body, or what has to be fixed first. Rows left completely blank are dropped. */
export function validate(d: RecipeDraft): { ok: true; input: RecipeInput } | { ok: false; errors: DraftErrors } {
  const errors: DraftErrors = { ingredients: {} };
  const name = d.name.trim();
  if (!name) errors.name = 'Ponle un nombre a la receta';

  let prepMinutes: number | undefined;
  if (d.prepMinutes.trim()) {
    const n = Number(d.prepMinutes.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 1440) prepMinutes = n;
    else errors.prepMinutes = 'Entre 1 y 1440 minutos';
  }

  const ingredients: RecipeInput['ingredients'] = [];
  for (const row of d.ingredients) {
    const rowName = row.name.trim();
    const quantity = row.unit === 'al gusto' ? null : parseQuantity(row.quantity);
    if (!rowName && quantity === null) continue;
    if (!rowName) errors.ingredients[row.key] = 'Escribe el ingrediente';
    else if (quantity === 'invalid') errors.ingredients[row.key] = 'Cantidad no válida';
    else ingredients.push({ name: rowName, unit: row.unit, ...(quantity === null ? {} : { quantity }) });
  }

  if (errors.name || errors.prepMinutes || Object.keys(errors.ingredients).length) return { ok: false, errors };
  return {
    ok: true,
    input: { name, servings: d.servings, steps: d.steps.trim(), prepMinutes, tags: d.tags, ingredients },
  };
}

export type SaveFailure = 'offline' | 'gone' | 'rejected' | 'photo' | 'photoRejected';

/** Why saving failed, from the HTTP status (0 when the request never got an answer). */
export function saveFailure(status: number, step: 'recipe' | 'photo'): SaveFailure {
  if (status === 404) return 'gone';
  const rejected = status >= 400 && status < 500;
  if (step === 'photo') return rejected ? 'photoRejected' : 'photo';
  return rejected ? 'rejected' : 'offline';
}

export type Save =
  | { status: 'editing' }
  | { status: 'saving' }
  | { status: 'failed'; reason: SaveFailure }
  | { status: 'saved'; id: string };

export type SaveEvent = { type: 'SUBMIT' } | { type: 'SAVED'; id: string } | { type: 'FAILED'; reason: SaveFailure };

export function saveReducer(state: Save, event: SaveEvent): Save {
  switch (event.type) {
    case 'SUBMIT':
      return state.status === 'editing' || state.status === 'failed' ? { status: 'saving' } : state;
    case 'SAVED':
      return state.status === 'saving' ? { status: 'saved', id: event.id } : state;
    case 'FAILED':
      return state.status === 'saving' ? { status: 'failed', reason: event.reason } : state;
  }
}
