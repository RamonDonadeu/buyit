import type { NormalizedProduct } from './types.js';

// Consum's web shop serves its catalog from a public JSON API (undocumented, unofficial):
// keep request volume low and be ready for the shape to change.
const BASE = 'https://tienda.consum.es/api/rest/V1.0';
const PAGE_SIZE = 100; // the API caps pages at 100

interface ConsumPrice {
  id: string; // 'PRICE' | 'OFFER_PRICE'
  toDate?: string;
  value: { centAmount: number; centUnitAmount: number }; // despite the name, both are euros
}

export interface ConsumProduct {
  id: number;
  code: string;
  ean?: string | null;
  productData: {
    name: string;
    brand?: { name?: string } | null;
    url?: string | null;
    imageURL?: string | null;
    description?: string | null;
    availability?: string;
    temporaryOutOfStock?: boolean;
  };
  priceData: { prices: ConsumPrice[]; unitPriceUnitType?: string | null };
  media?: { url: string; order?: number; type?: string }[];
  categories?: { id: number; name: string }[];
}

const titleCase = (s: string) => s.toLowerCase().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());

/**
 * Unit price label like "1 Kg", "100 Gr", "1 L", "100 Ml", "1 U" → multiplier to get €/kg, €/L or €/ud.
 */
export function referenceUnit(label: string | null | undefined): { format: string; factor: number } | null {
  const m = label?.trim().match(/^([\d.,]+)\s*([a-zA-Z]+)$/);
  if (!m) return null;
  const qty = Number(m[1]!.replace(',', '.'));
  const unit = m[2]!.toLowerCase();
  if (!qty) return null;
  if (unit === 'kg') return { format: 'kg', factor: 1 / qty };
  if (unit === 'gr' || unit === 'g') return { format: 'kg', factor: 1000 / qty };
  if (unit === 'l') return { format: 'L', factor: 1 / qty };
  if (unit === 'ml') return { format: 'L', factor: 1000 / qty };
  if (unit === 'cl') return { format: 'L', factor: 100 / qty };
  if (unit === 'u' || unit === 'ud') return { format: 'ud', factor: 1 / qty };
  return null;
}

/**
 * productData.imageURL points at "<code>.jpg", which the Consum CDN answers with 404 for most
 * products; the gallery in `media` ("<code>_001.jpg"...) is what their shop actually shows.
 */
export function pickImage(p: ConsumProduct): string | null {
  const gallery = [...(p.media ?? [])]
    .filter((m) => m.url && (!m.type || m.type === 'P'))
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  return gallery[0]?.url ?? p.productData.imageURL ?? null;
}

export function normalizeConsum(p: ConsumProduct, now = new Date()): NormalizedProduct {
  const d = p.productData;
  // Use the active offer price when there is one.
  const active = p.priceData.prices.filter((x) => !x.toDate || new Date(x.toDate) >= now);
  const regular = active.find((x) => x.id === 'PRICE');
  const chosen = active.find((x) => x.id === 'OFFER_PRICE') ?? regular ?? active[0];
  const ref = referenceUnit(p.priceData.unitPriceUnitType);

  // Mercadona names include the brand ("… Hacendado"); do the same so both stores search alike.
  const brand = d.brand?.name ? titleCase(d.brand.name) : null;
  const name = brand && !d.name.toLowerCase().includes(brand.toLowerCase()) ? `${d.name} ${brand}` : d.name;
  // The description is the name plus the pack size ("Té Negro 25 Bolsitas 25 U").
  const size = d.description?.startsWith(d.name) ? d.description.slice(d.name.length).trim() : '';

  return {
    externalId: String(p.id),
    name,
    packaging: size || null,
    thumbnail: pickImage(p),
    url: d.url ?? null,
    ean: p.ean || null,
    categoryPath: (p.categories ?? []).map((c) => c.name),
    price: chosen ? chosen.value.centAmount.toFixed(2) : null,
    regularPrice:
      chosen?.id === 'OFFER_PRICE' && regular && regular.value.centAmount > chosen.value.centAmount
        ? regular.value.centAmount.toFixed(2)
        : null,
    referencePrice: chosen && ref ? (chosen.value.centUnitAmount * ref.factor).toFixed(3) : null,
    referenceFormat: ref?.format ?? null,
    unitSize: null,
    sizeFormat: null,
    available: d.availability !== '0' && !d.temporaryOutOfStock,
    raw: p,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function* fetchConsum(delayMs = 300): AsyncGenerator<NormalizedProduct[]> {
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const res = await fetch(`${BASE}/catalog/product?limit=${PAGE_SIZE}&offset=${offset}`, {
      headers: { 'user-agent': 'listacompra-ingestor/0.1', accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`Consum offset ${offset} -> HTTP ${res.status}`);
    const page = (await res.json()) as { products: ConsumProduct[]; hasMore: boolean };
    yield page.products.map((p) => normalizeConsum(p));
    if (!page.hasMore || page.products.length === 0) return;
    await sleep(delayMs);
  }
}
