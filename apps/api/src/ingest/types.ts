/** A product as every ingestor hands it to `saveProducts`, whatever the store. */
export interface NormalizedProduct {
  externalId: string;
  name: string;
  packaging: string | null;
  thumbnail: string | null;
  url: string | null;
  /** Barcode, when the store exposes it; used later to match the same product across stores. */
  ean?: string | null;
  categoryPath: string[];
  price: string | null;
  /** Price before the current offer or price drop; null when the product is not discounted. */
  regularPrice: string | null;
  /** Price per reference unit (referenceFormat: 'kg', 'L' or 'ud'). */
  referencePrice: string | null;
  referenceFormat: string | null;
  unitSize: string | null;
  sizeFormat: string | null;
  available: boolean;
  raw: unknown;
}

export interface StoreSource {
  id: string;
  name: string;
  /** Yields batches of products; implementations must throttle their own requests. */
  fetch: () => AsyncGenerator<NormalizedProduct[]>;
}
