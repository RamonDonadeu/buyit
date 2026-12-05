/**
 * Reviewing ingredients before they go to the list: what the server suggests, what the user
 * changed on top of it, and sending the result.
 *
 *   idle ──SEND──▶ sending ──SENT──▶ sent
 *     ▲               └──FAILED──▶ failed ──SEND──▶ sending     (the review is never touched)
 */
import { formatQuantity, type Unit } from './recipe-form';

/** An ingredient to buy, before matching. */
export interface Wanted {
  name: string;
  quantity: number | null;
  unit: Unit;
  /** Where it comes from, e.g. a recipe name. */
  source?: string;
}

export interface MatchInput {
  name: string;
  unit: Unit;
  quantity?: number;
  source?: string;
  productId?: string;
}

/** A product as an option for one ingredient. */
export interface Candidate {
  id: string;
  storeId: string;
  storeName: string;
  name: string;
  packaging: string | null;
  thumbnail: string | null;
  price: string | null;
  packages: number;
  /** False when the amount cannot be compared with the pack and `packages` is just one. */
  calculated: boolean;
}

export type MatchSource = 'picked' | 'remembered' | 'favorite' | 'search' | 'textOnly' | 'notFound';

export interface Suggestion {
  name: string;
  quantity: number | null;
  unit: Unit;
  /** Positions in the request of the ingredients this line adds up. */
  inputs: number[];
  sources: string[];
  key: string;
  pantry: boolean;
  source: MatchSource;
  confident: boolean;
  product: Candidate | null;
  alternatives: Candidate[];
}

/** What the user changed on a line; it survives the amounts being recalculated. */
export interface Edit {
  pick?: Candidate | 'text';
  pantry?: boolean;
  checked?: boolean;
  packages?: number;
}
export type Edits = Record<string, Edit>;

/** What the target list already has. */
export interface ListedProduct {
  checked: boolean;
  quantity: number;
  product: { id: string } | null;
}

export interface Row {
  id: string;
  suggestion: Suggestion;
  product: Candidate | null;
  packages: number;
  checked: boolean;
  pantry: boolean;
  /** The product is on the target list already, still to buy or already bought. */
  onList: { bought: boolean; quantity: number } | null;
}

const MEASURES: Partial<Record<Unit, Unit>> = { kg: 'g', l: 'ml' };

/** Stable while amounts change: "1200 g" and "1,2 kg" are the same line. */
export const rowId = (s: Pick<Suggestion, 'key' | 'unit'>) => `${s.key}|${MEASURES[s.unit] ?? s.unit}`;

/** The amounts for `factor` times what the recipe makes. */
export function scale(wanted: Wanted[], factor: number): Wanted[] {
  return wanted.map((w) => ({
    ...w,
    quantity: w.quantity === null ? null : Math.max(0.001, Math.round(w.quantity * factor * 1000) / 1000),
  }));
}

/** The request body: the user's picks ride along so the server counts packages for them. */
export function matchInputs(wanted: Wanted[], previous: Suggestion[], edits: Edits): MatchInput[] {
  const picked = new Map<number, string>();
  for (const s of previous) {
    const pick = edits[rowId(s)]?.pick;
    if (pick && pick !== 'text') s.inputs.forEach((i) => picked.set(i, pick.id));
  }
  return wanted.map((w, i) => ({
    name: w.name,
    unit: w.unit,
    ...(w.quantity === null ? {} : { quantity: w.quantity }),
    ...(w.source ? { source: w.source } : {}),
    ...(picked.has(i) ? { productId: picked.get(i) } : {}),
  }));
}

function listed(product: Candidate | null, items: ListedProduct[]): Row['onList'] {
  const same = product ? items.filter((i) => i.product?.id === product.id) : [];
  const found = same.find((i) => !i.checked) ?? same[0];
  return found ? { bought: found.checked, quantity: found.quantity } : null;
}

export function buildRows(suggestions: Suggestion[], edits: Edits, items: ListedProduct[]): Row[] {
  return suggestions.map((suggestion) => {
    const id = rowId(suggestion);
    const edit = edits[id] ?? {};
    let product = suggestion.product;
    if (edit.pick === 'text') product = null;
    // The server's copy of a pick has the packages for the current amount.
    else if (edit.pick && edit.pick.id !== product?.id) product = edit.pick;
    const pantry = edit.pantry ?? suggestion.pantry;
    return {
      id,
      suggestion,
      product,
      packages: product ? (edit.packages ?? product.packages) : 1,
      checked: edit.checked ?? !pantry,
      pantry,
      onList: listed(product, items),
    };
  });
}

export function editRow(edits: Edits, id: string, change: Edit): Edits {
  const next = { ...edits[id], ...change };
  // A different product comes with its own package count.
  if ('pick' in change) delete next.packages;
  // Marking "we always have it" takes it off this shop, and back.
  if (change.pantry !== undefined) next.checked = !change.pantry;
  return { ...edits, [id]: next };
}

/** After the amounts change, hand-set package counts no longer apply. */
export function withoutPackageEdits(edits: Edits): Edits {
  return Object.fromEntries(Object.entries(edits).map(([id, { packages: _, ...edit }]) => [id, edit]));
}

const MAX_NAME = 200;

/** The line added when there is no product: the ingredient and its amount. */
export function textLine(s: Pick<Suggestion, 'name' | 'quantity' | 'unit'>): string {
  const amount = formatQuantity(s.quantity, s.unit);
  return (amount ? `${s.name} (${amount})` : s.name).slice(0, MAX_NAME);
}

export interface Choice {
  name: string;
  productId?: string;
  textOnly?: boolean;
  pantry?: boolean;
}

export interface Reviewed {
  items: { productId?: string; name?: string; quantity: number }[];
  choices: Choice[];
}

/** What confirming adds, and what the household should remember. */
export function reviewed(rows: Row[], edits: Edits): Reviewed {
  const items: Reviewed['items'] = [];
  const choices: Choice[] = [];
  for (const row of rows) {
    const edit = edits[row.id] ?? {};
    if (row.checked) {
      items.push(row.product ? { productId: row.product.id, quantity: row.packages } : { name: textLine(row.suggestion), quantity: 1 });
    }
    const choice: Choice = { name: row.suggestion.name };
    if (edit.pick === 'text') choice.textOnly = true;
    // Confirming a suggestion is choosing it; so is picking one, even for a line left out.
    else if (row.product && (row.checked || edit.pick)) choice.productId = row.product.id;
    if (row.pantry !== row.suggestion.pantry) choice.pantry = row.pantry;
    if (Object.keys(choice).length > 1) choices.push(choice);
  }
  return { items, choices };
}

export const estimatedTotal = (rows: Row[]) =>
  rows.reduce((sum, r) => (r.checked && r.product?.price ? sum + Number(r.product.price) * r.packages : sum), 0);

export interface Batch {
  id: string;
  content: string;
}

/** Retrying the same content keeps its id, so the server adds it only once. */
export function batchFor(previous: Batch | null, content: Reviewed, newId: () => string): Batch {
  const text = JSON.stringify(content);
  return previous?.content === text ? previous : { id: newId(), content: text };
}

export type Send = { status: 'idle' } | { status: 'sending' } | { status: 'failed' } | { status: 'sent' };
export type SendEvent = { type: 'SEND' } | { type: 'SENT' } | { type: 'FAILED' } | { type: 'EDITED' };

export function sendReducer(state: Send, event: SendEvent): Send {
  switch (event.type) {
    case 'SEND':
      return state.status === 'idle' || state.status === 'failed' ? { status: 'sending' } : state;
    case 'SENT':
      return state.status === 'sending' ? { status: 'sent' } : state;
    case 'FAILED':
      return state.status === 'sending' ? { status: 'failed' } : state;
    case 'EDITED':
      return state.status === 'failed' ? { status: 'idle' } : state;
  }
}
