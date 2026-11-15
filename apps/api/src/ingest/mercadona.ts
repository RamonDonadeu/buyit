// Mercadona exposes the JSON API its own web shop uses. It is undocumented and unofficial:
// keep request volume low and be ready for the shape to change.
import type { NormalizedProduct } from './types.js';

export type { NormalizedProduct };

const BASE = 'https://tienda.mercadona.es/api';

interface MercadonaProduct {
  id: string;
  display_name: string;
  packaging?: string | null;
  thumbnail?: string | null;
  share_url?: string | null;
  published?: boolean;
  price_instructions?: {
    unit_price?: string | null;
    previous_unit_price?: string | null;
    reference_price?: string | null;
    reference_format?: string | null;
    unit_size?: number | null;
    size_format?: string | null;
  };
}

interface MercadonaCategory {
  id: number;
  name: string;
  categories?: MercadonaCategory[];
  products?: MercadonaProduct[];
}

const num = (v: string | number | null | undefined) =>
  v == null || v === '' ? null : String(Number(v));

export function normalizeProduct(p: MercadonaProduct, categoryPath: string[]): NormalizedProduct {
  const pi = p.price_instructions ?? {};
  // Mercadona has no promotions, but shows the previous price when a price drops: treat that as the offer.
  const price = pi.unit_price != null ? Number(pi.unit_price) : null;
  const previous = pi.previous_unit_price?.trim() ? Number(pi.previous_unit_price) : null;
  const dropped = price != null && previous != null && previous > price;
  return {
    externalId: String(p.id),
    name: p.display_name,
    packaging: p.packaging || null,
    thumbnail: p.thumbnail ?? null,
    url: p.share_url ?? null,
    categoryPath,
    price: price != null ? price.toFixed(2) : null,
    regularPrice: dropped ? previous!.toFixed(2) : null,
    referencePrice: num(pi.reference_price),
    referenceFormat: pi.reference_format ?? null,
    unitSize: num(pi.unit_size),
    sizeFormat: pi.size_format ?? null,
    available: p.published !== false,
    raw: p,
  };
}

/** Flattens a category tree (as returned by /categories/{id}/) into products with their path. */
export function collectProducts(cat: MercadonaCategory, path: string[] = []): NormalizedProduct[] {
  const here = [...path, cat.name];
  const own = (cat.products ?? []).map((p) => normalizeProduct(p, here));
  const nested = (cat.categories ?? []).flatMap((c) => collectProducts(c, here));
  return [...own, ...nested];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson<T>(path: string, warehouse: string): Promise<T> {
  const res = await fetch(`${BASE}${path}${path.includes('?') ? '&' : '?'}lang=es&wh=${warehouse}`, {
    headers: { 'user-agent': 'listacompra-ingestor/0.1' },
  });
  if (!res.ok) throw new Error(`Mercadona ${path} -> HTTP ${res.status}`);
  return (await res.json()) as T;
}

/**
 * Streams products category by category. `warehouse` selects the price zone
 * (e.g. 'mad1', 'bcn1', 'vlc1'); prices can differ between zones.
 */
export async function* fetchMercadona(
  warehouse = 'mad1',
  delayMs = 250,
): AsyncGenerator<NormalizedProduct[]> {
  const top = await getJson<{ results: MercadonaCategory[] }>('/categories/', warehouse);
  for (const group of top.results) {
    for (const sub of group.categories ?? []) {
      await sleep(delayMs);
      const detail = await getJson<MercadonaCategory>(`/categories/${sub.id}/`, warehouse);
      yield collectProducts(detail, [group.name]);
    }
  }
}
