/** The estimated cost of a recipe, as the API gives it, and how to put it in words. */
import type { Suggestion } from './review';

export type Excluded = 'pantry' | 'noQuantity' | 'textOnly' | 'noProduct' | 'units';

export interface CostFigures {
  /** Null (like the other amounts) when nothing could be priced: that is not zero. */
  total: string | null;
  perServing: string | null;
  household: string | null;
  counted: number;
  excluded: number;
}

export interface CostLine extends Suggestion {
  cost: string | null;
  excluded: Excluded | null;
}

export interface RecipeCost {
  storeId: string;
  householdSize: number;
  figures: CostFigures;
  lines: CostLine[];
}

export const EXCLUDED_TEXT: Record<Excluded, string> = {
  pantry: 'siempre tengo',
  noQuantity: 'sin cantidad',
  textOnly: 'sin producto',
  noProduct: 'sin producto',
  units: 'unidades no comparables',
};

/** "sal (siempre tengo), azafrán (sin producto)" */
export const notCounted = (lines: Pick<CostLine, 'name' | 'excluded'>[]) =>
  lines
    .filter((l) => l.excluded)
    .map((l) => `${l.name} (${EXCLUDED_TEXT[l.excluded!]})`)
    .join(', ');

const money = (amount: string) => `${amount.replace('.', ',')} €`;

/** The recipe list's short form; nothing when there is no estimate. */
export function perServingLabel(f: CostFigures): string | null {
  if (f.perServing === null) return null;
  return `≈ ${money(f.perServing)}/ración${f.excluded ? ' (incompleto)' : ''}`;
}
