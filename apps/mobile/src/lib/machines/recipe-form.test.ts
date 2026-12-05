import { describe, expect, it } from 'vitest';
import {
  draftOf,
  formatQuantity,
  isDirty,
  moveIngredient,
  newIngredient,
  parseQuantity,
  removeIngredient,
  saveFailure,
  saveReducer,
  toggleTag,
  updateIngredient,
  validate,
  type RecipeDraft,
  type Save,
} from './recipe-form';

const recipe = {
  name: 'Paella',
  servings: 4,
  steps: 'Cocer.',
  prepMinutes: 45,
  tags: ['Comida'],
  ingredients: [
    { name: 'arroz', quantity: 300, unit: 'g' as const },
    { name: 'caldo', quantity: 0.75, unit: 'l' as const },
  ],
};

const names = (d: RecipeDraft) => d.ingredients.map((i) => i.name);

describe('quantities', () => {
  it('accepts both decimal separators and nothing at all', () => {
    expect(parseQuantity('1,5')).toBe(1.5);
    expect(parseQuantity(' 300 ')).toBe(300);
    expect(parseQuantity('.5')).toBe(0.5);
    expect(parseQuantity('')).toBeNull();
  });

  it('rejects what is not a positive number in range', () => {
    for (const bad of ['0', '-1', 'dos', '1.2.3', '200000', '0,0001']) expect(parseQuantity(bad)).toBe('invalid');
  });

  it('reads as in Spanish', () => {
    expect(formatQuantity(0.75, 'l')).toBe('0,75 l');
    expect(formatQuantity(1, 'cucharada')).toBe('1 cucharada');
    expect(formatQuantity(2, 'cucharada')).toBe('2 cucharadas');
    expect(formatQuantity(null, 'ud')).toBe('');
    expect(formatQuantity(null, 'al gusto')).toBe('al gusto');
  });
});

describe('draft', () => {
  it('starts empty with the household size as servings', () => {
    expect(draftOf(null, 3)).toMatchObject({ name: '', servings: 3, ingredients: [] });
  });

  it('round-trips a saved recipe', () => {
    const result = validate(draftOf(recipe, 2));
    expect(result).toEqual({ ok: true, input: recipe });
  });

  it('is dirty only after a real change', () => {
    const original = draftOf(recipe, 2);
    expect(isDirty(original, draftOf(recipe, 2))).toBe(false);
    expect(isDirty(original, toggleTag(toggleTag(original, 'Cena'), 'Cena'))).toBe(false);
    expect(isDirty(original, { ...original, servings: 5 })).toBe(true);
    expect(isDirty(original, moveIngredient(original, original.ingredients[0].key, 1))).toBe(true);
  });

  it('reorders and removes ingredients', () => {
    const d = draftOf(recipe, 2);
    const [first, second] = d.ingredients;
    expect(names(moveIngredient(d, second.key, -1))).toEqual(['caldo', 'arroz']);
    expect(moveIngredient(d, first.key, -1)).toBe(d);
    expect(moveIngredient(d, second.key, 1)).toBe(d);
    expect(names(removeIngredient(d, first.key))).toEqual(['caldo']);
  });

  it('needs only a name, and drops blank rows', () => {
    const d = { ...draftOf(null, 2), name: ' Tostadas ', ingredients: [newIngredient()] };
    expect(validate(d)).toEqual({
      ok: true,
      input: { name: 'Tostadas', servings: 2, steps: '', prepMinutes: undefined, tags: [], ingredients: [] },
    });
  });

  it('never sends a quantity with "al gusto"', () => {
    let d = { ...draftOf(null, 2), name: 'Sopa', ingredients: [newIngredient()] };
    d = updateIngredient(d, d.ingredients[0].key, { name: 'sal', quantity: 'x', unit: 'al gusto' });
    const result = validate(d);
    expect(result.ok && result.input.ingredients).toEqual([{ name: 'sal', unit: 'al gusto' }]);
  });

  it('says what to fix', () => {
    const noName = newIngredient();
    const badAmount = { ...newIngredient(), name: 'arroz', quantity: 'mucho' };
    const d = { ...draftOf(null, 2), prepMinutes: '2000', ingredients: [{ ...noName, quantity: '3' }, badAmount] };
    const result = validate(d);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.name).toBeDefined();
    expect(result.errors.prepMinutes).toBeDefined();
    expect(Object.keys(result.errors.ingredients)).toEqual([noName.key, badAmount.key]);
  });
});

describe('saving', () => {
  const editing: Save = { status: 'editing' };

  it('ignores a second submit while saving', () => {
    const saving = saveReducer(editing, { type: 'SUBMIT' });
    expect(saveReducer(saving, { type: 'SUBMIT' })).toBe(saving);
  });

  it('can be retried after a failure', () => {
    const failed = saveReducer({ status: 'saving' }, { type: 'FAILED', reason: 'offline' });
    expect(failed).toEqual({ status: 'failed', reason: 'offline' });
    expect(saveReducer(failed, { type: 'SUBMIT' })).toEqual({ status: 'saving' });
  });

  it('tells a refused photo from one that could not be sent, and from a failed recipe', () => {
    expect(saveFailure(413, 'photo')).toBe('photoRejected');
    expect(saveFailure(500, 'photo')).toBe('photo');
    expect(saveFailure(0, 'photo')).toBe('photo');
    expect(saveFailure(400, 'recipe')).toBe('rejected');
    expect(saveFailure(0, 'recipe')).toBe('offline');
    expect(saveFailure(404, 'photo')).toBe('gone');
  });

  it('ends once saved', () => {
    const saved = saveReducer({ status: 'saving' }, { type: 'SAVED', id: 'r1' });
    expect(saveReducer(saved, { type: 'SUBMIT' })).toBe(saved);
    expect(saveReducer(editing, { type: 'SAVED', id: 'r1' })).toBe(editing);
  });
});
