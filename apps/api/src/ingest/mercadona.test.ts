import { describe, expect, it } from 'vitest';
import { collectProducts } from './mercadona.js';

describe('collectProducts', () => {
  it('flattens nested categories and normalizes prices', () => {
    const tree = {
      id: 112,
      name: 'Aceite, vinagre y sal',
      categories: [
        {
          id: 420,
          name: 'Aceite de oliva',
          products: [
            {
              id: '4241',
              display_name: 'Aceite de oliva 0,4º Hacendado',
              packaging: 'Garrafa',
              share_url: 'https://tienda.mercadona.es/product/4241',
              price_instructions: {
                unit_price: '16.75',
                reference_price: '3.350',
                reference_format: 'L',
                unit_size: 5.0,
                size_format: 'l',
              },
            },
          ],
        },
      ],
    };
    const [p] = collectProducts(tree, ['Aceite, especias y salsas']);
    expect(p).toMatchObject({
      externalId: '4241',
      price: '16.75',
      referencePrice: '3.35',
      referenceFormat: 'L',
      categoryPath: ['Aceite, especias y salsas', 'Aceite, vinagre y sal', 'Aceite de oliva'],
    });
  });

  it('treats a lower price than previous_unit_price as a price drop', () => {
    const product = (unit: string, previous: string | null) => ({
      id: '1',
      display_name: 'X',
      price_instructions: { unit_price: unit, previous_unit_price: previous },
    });
    const [dropped] = collectProducts({ id: 1, name: 'C', products: [product('16.75', '       17.25')] });
    expect(dropped!.regularPrice).toBe('17.25');
    const [same] = collectProducts({ id: 1, name: 'C', products: [product('16.75', null)] });
    expect(same!.regularPrice).toBeNull();
    const [higher] = collectProducts({ id: 1, name: 'C', products: [product('18.00', '17.25')] });
    expect(higher!.regularPrice).toBeNull();
  });
});
