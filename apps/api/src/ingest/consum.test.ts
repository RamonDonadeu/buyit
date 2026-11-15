import { describe, expect, it } from 'vitest';
import { normalizeConsum, referenceUnit, type ConsumProduct } from './consum.js';

const base: ConsumProduct = {
  id: 5540,
  code: '7034754',
  ean: '8412900713218',
  productData: {
    name: 'Té NEGRO BREAKFAST 25 Bolsitas',
    brand: { name: 'POMPADOUR' },
    url: 'https://tienda.consum.es/es/p/te/7034754',
    imageURL: 'https://cdn/7034754.jpg',
    description: 'Té NEGRO BREAKFAST 25 Bolsitas 25 U',
    availability: '1',
    temporaryOutOfStock: false,
  },
  priceData: {
    prices: [{ id: 'PRICE', toDate: '2099-12-31T22:59:59Z', value: { centAmount: 2.29, centUnitAmount: 0.09 } }],
    unitPriceUnitType: '1 U',
  },
  categories: [{ id: 1933, name: 'Té' }],
};

describe('normalizeConsum', () => {
  it('maps name+brand, size, EAN, price and category', () => {
    expect(normalizeConsum(base)).toMatchObject({
      externalId: '5540',
      name: 'Té NEGRO BREAKFAST 25 Bolsitas Pompadour',
      packaging: '25 U',
      ean: '8412900713218',
      price: '2.29',
      referencePrice: '0.090',
      referenceFormat: 'ud',
      categoryPath: ['Té'],
      available: true,
    });
  });

  it('prefers an active offer price and normalizes per-100g prices to €/kg', () => {
    const p = normalizeConsum({
      ...base,
      priceData: {
        prices: [
          { id: 'PRICE', value: { centAmount: 3, centUnitAmount: 1.5 } },
          { id: 'OFFER_PRICE', toDate: '2099-01-01T00:00:00Z', value: { centAmount: 2.5, centUnitAmount: 1.25 } },
        ],
        unitPriceUnitType: '100 Gr',
      },
    });
    expect(p.price).toBe('2.50');
    expect(p.regularPrice).toBe('3.00');
    expect(p.referencePrice).toBe('12.500');
    expect(p.referenceFormat).toBe('kg');
  });

  it('ignores expired offers and marks out-of-stock products unavailable', () => {
    const p = normalizeConsum(
      {
        ...base,
        productData: { ...base.productData, temporaryOutOfStock: true },
        priceData: {
          prices: [
            { id: 'PRICE', value: { centAmount: 3, centUnitAmount: 3 } },
            { id: 'OFFER_PRICE', toDate: '2020-01-01T00:00:00Z', value: { centAmount: 1, centUnitAmount: 1 } },
          ],
          unitPriceUnitType: '1 Kg',
        },
      },
      new Date('2026-11-07'),
    );
    expect(p.price).toBe('3.00');
    expect(p.regularPrice).toBeNull(); // the offer expired
    expect(p.available).toBe(false);
  });
});

describe('pickImage', () => {
  it('uses the first gallery image, not the broken imageURL', () => {
    const p = normalizeConsum({
      ...base,
      media: [
        { url: 'https://cdn/7034754_002.jpg', order: 2, type: 'P' },
        { url: 'https://cdn/7034754_001.jpg', order: 1, type: 'P' },
      ],
    });
    expect(p.thumbnail).toBe('https://cdn/7034754_001.jpg');
  });
  it('falls back to imageURL when there is no gallery', () => {
    expect(normalizeConsum(base).thumbnail).toBe('https://cdn/7034754.jpg');
  });
});

describe('referenceUnit', () => {
  it.each([
    ['1 Kg', 'kg', 1],
    ['100 Gr', 'kg', 10],
    ['1 L', 'L', 1],
    ['100 Ml', 'L', 10],
    ['1 U', 'ud', 1],
  ])('%s', (label, format, factor) => {
    expect(referenceUnit(label)).toEqual({ format, factor });
  });
  it('returns null for unknown labels', () => expect(referenceUnit('')).toBeNull());
});
