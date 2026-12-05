import { describe, expect, it } from 'vitest';
import {
  batchFor,
  buildRows,
  editRow,
  estimatedTotal,
  matchInputs,
  reviewed,
  rowId,
  scale,
  sendReducer,
  textLine,
  withoutPackageEdits,
  type Candidate,
  type Suggestion,
  type Wanted,
} from './review';

const product = (id: string, packages = 1, price = '1.50'): Candidate => ({
  id,
  storeId: 'mercadona',
  storeName: 'Mercadona',
  name: id,
  packaging: null,
  thumbnail: null,
  price,
  packages,
  calculated: true,
});

const suggestion = (key: string, over: Partial<Suggestion> = {}): Suggestion => ({
  name: key,
  quantity: 300,
  unit: 'g',
  inputs: [0],
  sources: [],
  key,
  pantry: false,
  source: 'search',
  confident: true,
  product: product(`${key}-1`, 2),
  alternatives: [],
  ...over,
});

describe('amounts', () => {
  const wanted: Wanted[] = [
    { name: 'arroz', quantity: 300, unit: 'g' },
    { name: 'sal', quantity: null, unit: 'al gusto' },
  ];

  it('doubles for twice the diners and leaves "al gusto" alone', () => {
    expect(scale(wanted, 4 / 2).map((w) => w.quantity)).toEqual([600, null]);
    expect(scale(wanted, 1 / 3)[0].quantity).toBe(100);
  });

  it('keeps the same line when grams become kilos', () => {
    expect(rowId({ key: 'arroz', unit: 'g' })).toBe(rowId({ key: 'arroz', unit: 'kg' }));
    expect(rowId({ key: 'arroz', unit: 'g' })).not.toBe(rowId({ key: 'arroz', unit: 'ud' }));
  });

  it('asks for the packages of the picked product on every ingredient of its line', () => {
    const s = suggestion('arroz', { inputs: [0, 2] });
    const edits = editRow({}, rowId(s), { pick: product('other') });
    const inputs = matchInputs([...wanted, wanted[0]], [s], edits);
    expect(inputs.map((i) => i.productId)).toEqual(['other', undefined, 'other']);
    expect(inputs[1]).toEqual({ name: 'sal', unit: 'al gusto' });
  });
});

describe('rows', () => {
  const rice = suggestion('arroz');
  const salt = suggestion('sal', { pantry: true });

  it('leaves pantry ingredients unchecked', () => {
    expect(buildRows([rice, salt], {}, []).map((r) => r.checked)).toEqual([true, false]);
  });

  it('marks and unmarks "we always have it"', () => {
    const marked = editRow({}, rowId(rice), { pantry: true });
    expect(buildRows([rice], marked, [])[0]).toMatchObject({ pantry: true, checked: false });
    const unmarked = editRow({}, rowId(salt), { pantry: false });
    expect(buildRows([salt], unmarked, [])[0]).toMatchObject({ pantry: false, checked: true });
  });

  it('uses the picked product and forgets a hand-set count when it changes', () => {
    let edits = editRow({}, rowId(rice), { packages: 7 });
    expect(buildRows([rice], edits, [])[0].packages).toBe(7);
    edits = editRow(edits, rowId(rice), { pick: product('brown', 3) });
    expect(buildRows([rice], edits, [])[0]).toMatchObject({ packages: 3, product: { id: 'brown' } });
  });

  it('prefers the fresh package count the server sends for a pick', () => {
    const edits = editRow({}, rowId(rice), { pick: product('brown', 3) });
    const recounted = suggestion('arroz', { product: product('brown', 6) });
    expect(buildRows([recounted], edits, [])[0].packages).toBe(6);
  });

  it('drops hand-set counts when amounts change', () => {
    const edits = editRow(editRow({}, rowId(rice), { checked: false }), rowId(rice), { packages: 7 });
    expect(withoutPackageEdits(edits)[rowId(rice)]).toEqual({ checked: false });
  });

  it('says what the list already has, pending before bought', () => {
    const on = { id: 'arroz-1' };
    const items = [
      { checked: true, quantity: 5, product: on },
      { checked: false, quantity: 2, product: on },
    ];
    expect(buildRows([rice], {}, items)[0].onList).toEqual({ bought: false, quantity: 2 });
    expect(buildRows([rice], {}, items.slice(0, 1))[0].onList).toEqual({ bought: true, quantity: 5 });
    expect(buildRows([salt], {}, items)[0].onList).toBeNull();
  });
});

describe('confirming', () => {
  const rice = suggestion('arroz');
  const salt = suggestion('sal', { pantry: true });
  const saffron = suggestion('azafrán', { product: null, source: 'notFound', quantity: 1, unit: 'pizca' });

  it('adds only checked lines, text ones with their amount', () => {
    const rows = buildRows([rice, salt, saffron], {}, []);
    expect(reviewed(rows, {})).toEqual({
      items: [
        { productId: 'arroz-1', quantity: 2 },
        { name: 'azafrán (1 pizca)', quantity: 1 },
      ],
      choices: [{ name: 'arroz', productId: 'arroz-1' }],
    });
    expect(estimatedTotal(rows)).toBe(3);
  });

  it('remembers changes, also of lines left out', () => {
    let edits = editRow({}, rowId(salt), { pick: product('fina') });
    edits = editRow(edits, rowId(rice), { pick: 'text' });
    edits = editRow(edits, rowId(saffron), { pantry: true });
    expect(reviewed(buildRows([rice, salt, saffron], edits, []), edits).choices).toEqual([
      { name: 'arroz', textOnly: true },
      { name: 'sal', productId: 'fina' },
      { name: 'azafrán', pantry: true },
    ]);
  });

  it('caps long text lines', () => {
    expect(textLine({ name: 'a'.repeat(300), quantity: null, unit: 'ud' })).toHaveLength(200);
  });

  it('reuses the batch id only for the same content', () => {
    let n = 0;
    const id = () => String(++n);
    const content = { items: [{ productId: 'a', quantity: 1 }], choices: [] };
    const first = batchFor(null, content, id);
    expect(batchFor(first, { ...content }, id)).toBe(first);
    expect(batchFor(first, { ...content, items: [] }, id).id).toBe('2');
  });

  it('cannot be sent twice at once, and can be retried', () => {
    const sending = sendReducer({ status: 'idle' }, { type: 'SEND' });
    expect(sendReducer(sending, { type: 'SEND' })).toBe(sending);
    const failed = sendReducer(sending, { type: 'FAILED' });
    expect(sendReducer(failed, { type: 'SEND' })).toEqual({ status: 'sending' });
    const sent = sendReducer(sending, { type: 'SENT' });
    expect(sendReducer(sent, { type: 'SEND' })).toBe(sent);
  });
});
