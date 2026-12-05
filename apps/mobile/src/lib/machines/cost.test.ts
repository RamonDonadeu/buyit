import { describe, expect, it } from 'vitest';
import { notCounted, perServingLabel, type CostFigures } from './cost';

const figures: CostFigures = { total: '3.00', perServing: '0.75', household: '4.50', counted: 2, excluded: 0 };

describe('cost wording', () => {
  it('shows the price per serving as an estimate', () => {
    expect(perServingLabel(figures)).toBe('≈ 0,75 €/ración');
  });

  it('says when it is incomplete', () => {
    expect(perServingLabel({ ...figures, excluded: 1 })).toBe('≈ 0,75 €/ración (incompleto)');
  });

  it('shows nothing rather than zero', () => {
    expect(perServingLabel({ ...figures, total: null, perServing: null, household: null })).toBeNull();
  });

  it('lists what was left out and why', () => {
    expect(
      notCounted([
        { name: 'arroz', excluded: null },
        { name: 'sal', excluded: 'pantry' },
        { name: 'huevos', excluded: 'units' },
      ]),
    ).toBe('sal (siempre tengo), huevos (unidades no comparables)');
  });
});
