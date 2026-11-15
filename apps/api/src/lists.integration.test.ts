import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';

// Needs the local Postgres from docker-compose (with migrations applied and the catalog ingested).
const config = loadConfig({
  DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://listacompra:listacompra@localhost:5432/listacompra',
  JWT_SECRET: 'test-secret-test-secret-test-secret-123',
  AUTH_RATE_LIMIT: '1000',
} as NodeJS.ProcessEnv);

let app: FastifyInstance;
let sql: ReturnType<typeof createDb>['sql'];

beforeAll(async () => {
  const conn = createDb(config.DATABASE_URL);
  sql = conn.sql;
  app = await buildApp(config, conn.db);
});
afterAll(async () => {
  await app.close();
  await sql.end();
});

async function signup(name: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email: `${randomUUID()}@test.dev`, password: 'password123', name },
  });
  return { Authorization: `Bearer ${res.json().accessToken}` };
}

describe('shared lists', () => {
  it('allows PATCH and DELETE in CORS preflight (web client)', async () => {
    for (const method of ['PATCH', 'DELETE']) {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/items/x',
        headers: { origin: 'http://localhost:8081', 'access-control-request-method': method },
      });
      expect(res.headers['access-control-allow-methods']).toContain(method);
    }
  });

  it('requires auth', async () => {
    expect((await app.inject({ method: 'GET', url: '/lists' })).statusCode).toBe(401);
  });

  it('searches the catalog ignoring accents and case', async () => {
    const h = await signup('Searcher');
    const res = await app.inject({ method: 'GET', url: '/products/search?q=ACEITE%20oliva', headers: h });
    expect(res.statusCode).toBe(200);
    expect(res.json().items.length).toBeGreaterThan(0);
    const accent = await app.inject({ method: 'GET', url: '/products/search?q=bálsamo', headers: h });
    const plain = await app.inject({ method: 'GET', url: '/products/search?q=balsamo', headers: h });
    expect(plain.json().items.length).toBe(accent.json().items.length);
  });

  it('pages results 30 at a time without repeats, and filters by store', async () => {
    const h = await signup('Pager');
    const p1 = (await app.inject({ method: 'GET', url: '/products/search?q=leche', headers: h })).json();
    expect(p1.items).toHaveLength(30);
    expect(p1.nextOffset).toBe(30);
    const p2 = (await app.inject({ method: 'GET', url: `/products/search?q=leche&offset=${p1.nextOffset}`, headers: h })).json();
    const ids = new Set(p1.items.map((p: { id: string }) => p.id));
    expect(p2.items.some((p: { id: string }) => ids.has(p.id))).toBe(false);

    // Browsing with no query works too.
    const browse = (await app.inject({ method: 'GET', url: '/products/search', headers: h })).json();
    expect(browse.items).toHaveLength(30);

    const none = (await app.inject({ method: 'GET', url: '/products/search?q=leche&stores=nope', headers: h })).json();
    expect(none.items).toEqual([]);
    const merca = (await app.inject({ method: 'GET', url: '/products/search?q=leche&stores=mercadona', headers: h })).json();
    expect(merca.items.every((p: { storeId: string }) => p.storeId === 'mercadona')).toBe(true);

    const stores = (await app.inject({ method: 'GET', url: '/stores', headers: h })).json();
    expect(stores.find((s: { id: string }) => s.id === 'mercadona').productCount).toBeGreaterThan(1000);
  });

  it('keeps lists private until the household is shared via invite', async () => {
    const a = await signup('Ana');
    const b = await signup('Beto');

    const [home] = (await app.inject({ method: 'GET', url: '/households', headers: a })).json();
    const created = await app.inject({
      method: 'POST', url: '/lists', headers: a, payload: { householdId: home.id, name: 'Semana' },
    });
    expect(created.statusCode).toBe(201);
    const listId = created.json().id;

    const [product] = (await app.inject({ method: 'GET', url: '/products/search?q=leche', headers: a })).json().items;
    const add = await app.inject({
      method: 'POST', url: `/lists/${listId}/items`, headers: a, payload: { productId: product.id, quantity: 2 },
    });
    expect(add.statusCode).toBe(201);
    // Adding the same product again merges quantities.
    await app.inject({ method: 'POST', url: `/lists/${listId}/items`, headers: a, payload: { productId: product.id } });
    await app.inject({ method: 'POST', url: `/lists/${listId}/items`, headers: a, payload: { name: 'Pan' } });

    let detail = (await app.inject({ method: 'GET', url: `/lists/${listId}`, headers: a })).json();
    expect(detail.items).toHaveLength(2);
    expect(detail.items.find((i: { product: unknown }) => i.product).quantity).toBe(3);
    expect(Number(detail.estimatedTotal)).toBeCloseTo(Number(product.price) * 3, 2);

    // Beto cannot see or touch it yet.
    expect((await app.inject({ method: 'GET', url: `/lists/${listId}`, headers: b })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/lists', headers: b })).json()).toEqual([]);

    const inv = await app.inject({ method: 'POST', url: `/households/${home.id}/invites`, headers: a });
    const join = await app.inject({ method: 'POST', url: '/households/join', headers: b, payload: { code: inv.json().code.toLowerCase() } });
    expect(join.statusCode).toBe(200);
    expect(join.json().members).toHaveLength(2);

    // Now Beto sees the list and can check items off; Ana sees it.
    expect((await app.inject({ method: 'GET', url: '/lists', headers: b })).json()).toHaveLength(1);
    const itemId = detail.items[0].id;
    expect((await app.inject({ method: 'PATCH', url: `/items/${itemId}`, headers: b, payload: { checked: true } })).statusCode).toBe(200);
    detail = (await app.inject({ method: 'GET', url: `/lists/${listId}`, headers: a })).json();
    expect(detail.items.filter((i: { checked: boolean }) => i.checked)).toHaveLength(1);

    // "Devolver todo a la lista": the bought item comes back unchecked, for Ana and Beto alike.
    const restored = await app.inject({ method: 'POST', url: `/lists/${listId}/uncheck-all`, headers: b });
    expect(restored.json()).toEqual({ restored: 1 });
    detail = (await app.inject({ method: 'GET', url: `/lists/${listId}`, headers: a })).json();
    expect(detail.items.every((i: { checked: boolean }) => !i.checked)).toBe(true);
    const other = await signup('Ajeno');
    expect((await app.inject({ method: 'POST', url: `/lists/${listId}/uncheck-all`, headers: other })).statusCode).toBe(404);

    // Check it again and then clear the cart.
    await app.inject({ method: 'PATCH', url: `/items/${itemId}`, headers: b, payload: { checked: true } });
    await app.inject({ method: 'DELETE', url: `/lists/${listId}/checked`, headers: a });
    detail = (await app.inject({ method: 'GET', url: `/lists/${listId}`, headers: a })).json();
    expect(detail.items).toHaveLength(1);
  });

  it('sorts results alphabetically, with matching favorites first on a text search', async () => {
    const h = await signup('Fan');
    const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    // Letters A→Z first, then names starting with a number or symbol ("6 panes de leche").
    const key = (n: string) => (/^\p{L}/u.test(norm(n)) ? '0' : '1') + norm(n);
    const isSorted = (names: string[]) => names.every((n, i) => i === 0 || key(names[i - 1]!) <= key(n));
    const page = (await app.inject({ method: 'GET', url: '/products/search?q=leche', headers: h })).json();
    expect(isSorted(page.items.map((p: { name: string }) => p.name))).toBe(true);
    const browse = (await app.inject({ method: 'GET', url: '/products/search', headers: h })).json();
    expect(isSorted(browse.items.map((p: { name: string }) => p.name))).toBe(true);

    const last = page.items[page.items.length - 1];
    expect((await app.inject({ method: 'PUT', url: `/favorites/${last.id}`, headers: h })).statusCode).toBe(204);
    const again = (await app.inject({ method: 'GET', url: '/products/search?q=leche', headers: h })).json();
    expect(again.items[0]).toMatchObject({ id: last.id, isFavorite: true });
    // Opening Buscar with no text also starts with the favorites.
    const opened = (await app.inject({ method: 'GET', url: '/products/search', headers: h })).json();
    expect(opened.items[0]).toMatchObject({ id: last.id, isFavorite: true });

    const favs = (await app.inject({ method: 'GET', url: '/products/search?favorites=1', headers: h })).json();
    expect(favs.items.map((p: { id: string }) => p.id)).toEqual([last.id]);
    expect((await app.inject({ method: 'GET', url: '/favorites/ids', headers: h })).json()).toEqual([last.id]);

    // Favorites are per user.
    const other = await signup('Otro');
    expect((await app.inject({ method: 'GET', url: '/favorites/ids', headers: other })).json()).toEqual([]);

    await app.inject({ method: 'DELETE', url: `/favorites/${last.id}`, headers: h });
    expect((await app.inject({ method: 'GET', url: '/favorites/ids', headers: h })).json()).toEqual([]);
  });

  it('lists offers grouped by store, biggest discount first', async () => {
    const h = await signup('Cazaofertas');
    const page = (await app.inject({ method: 'GET', url: '/products/search?offers=1&limit=60', headers: h })).json();
    expect(page.items.length).toBeGreaterThan(0);
    type Offer = { storeName: string; price: string; regularPrice: string };
    const items: Offer[] = page.items;
    for (const p of items) expect(Number(p.regularPrice)).toBeGreaterThan(Number(p.price));
    const pct = (p: Offer) => 1 - Number(p.price) / Number(p.regularPrice);
    items.forEach((p, i) => {
      const prev = items[i - 1];
      if (prev && prev.storeName === p.storeName) expect(pct(prev)).toBeGreaterThanOrEqual(pct(p) - 1e-9);
    });
    // Non-offer search results carry regularPrice only when discounted.
    const normal = (await app.inject({ method: 'GET', url: '/products/search?q=leche', headers: h })).json();
    for (const p of normal.items as Offer[]) {
      if (p.regularPrice != null) expect(Number(p.regularPrice)).toBeGreaterThan(Number(p.price));
    }
  });

  it('serves a shared category tree that mixes stores, and filters by it', async () => {
    const h = await signup('Explorador');
    type Node = { name: string; count: number; subs: { name: string; count: number }[] };
    const tree: Node[] = (await app.inject({ method: 'GET', url: '/categories', headers: h })).json();
    expect(tree.length).toBeGreaterThanOrEqual(20);
    const aperitivos = tree.find((n) => n.name === 'Aperitivos')!;
    expect(aperitivos.subs.reduce((s, x) => s + x.count, 0)).toBeLessThanOrEqual(aperitivos.count);

    // Consum products land in the shared tree too.
    const consumOnly: Node[] = (await app.inject({ method: 'GET', url: '/categories?stores=consum', headers: h })).json();
    expect(consumOnly.find((n) => n.name === 'Aperitivos')!.count).toBeGreaterThan(0);

    const sub = aperitivos.subs[0]!;
    const page = (
      await app.inject({
        method: 'GET',
        url: `/products/search?cat1=${encodeURIComponent('Aperitivos')}&cat2=${encodeURIComponent(sub.name)}&limit=60`,
        headers: h,
      })
    ).json();
    expect(page.items.length).toBe(Math.min(sub.count, 60));
  });

  it('hides meat and fish for vegetarians, and every animal product for vegans', async () => {
    const h = await signup('Verde');
    const names = async (url: string) =>
      ((await app.inject({ method: 'GET', url, headers: h })).json().items as { name: string }[]).map((p) => p.name.toLowerCase());

    const pollo = await names('/products/search?q=pechuga%20pollo&limit=60');
    expect(pollo.length).toBeGreaterThan(0);
    const polloVeg = await names('/products/search?q=pollo&diet=vegetarian&limit=60');
    expect(polloVeg.some((n) => n.includes('pechuga'))).toBe(false);
    // What remains: words that only contain "pollo" (repollo), plant-based products, or pet food (never filtered).
    expect(
      polloVeg.every((n) => !/\bpollo\b/.test(n) || /vegetal|vegan|heura|gato|perro/.test(n)),
    ).toBe(true);

    const leche = await names('/products/search?q=leche%20entera&diet=vegetarian&limit=60');
    expect(leche.some((n) => n.startsWith('leche entera'))).toBe(true);
    const lecheVegan = await names('/products/search?q=leche%20entera&diet=vegan&limit=60');
    expect(lecheVegan.some((n) => n.startsWith('leche entera'))).toBe(false);
    expect((await names('/products/search?q=bebida%20avena&diet=vegan')).length).toBeGreaterThan(0);
    expect((await names('/products/search?q=bebida%20almendra&diet=vegan')).length).toBeGreaterThan(0);
    // Milk chocolate with almonds is not "almond milk".
    expect(await names('/products/search?q=chocolate%20con%20leche&diet=vegan&limit=60')).toEqual([]);
    expect((await names('/products/search?q=tofu&diet=vegan')).length).toBeGreaterThan(0);

    // Meat/fish categories shrink to their plant-based products (Heura, tofu, seitán…) or vanish.
    type Node = { name: string; count: number };
    const all: Node[] = (await app.inject({ method: 'GET', url: '/categories', headers: h })).json();
    const veg: Node[] = (await app.inject({ method: 'GET', url: '/categories?diet=vegetarian', headers: h })).json();
    expect(veg.some((n) => n.name === 'Marisco y pescado')).toBe(false);
    const carne = veg.find((n) => n.name === 'Carne');
    expect(carne?.count ?? 0).toBeLessThan(all.find((n) => n.name === 'Carne')!.count / 10);
    const carneNames = await names(`/products/search?diet=vegetarian&cat1=Carne&limit=60`);
    expect(carneNames.every((n) => /heura|tofu|seit[aá]n|vegetal|vegan/.test(n))).toBe(true);
    expect(veg.some((n) => n.name === 'Fruta y verdura')).toBe(true);
    // Non-food is never filtered.
    expect(veg.some((n) => n.name === 'Mascotas')).toBe(true);
  });

  it('accepts DELETE/POST with a JSON content-type and no body', async () => {
    const h = await signup('Borrador');
    const [home] = (await app.inject({ method: 'GET', url: '/households', headers: h })).json();
    const json = { ...h, 'content-type': 'application/json' };
    const inv = await app.inject({ method: 'POST', url: `/households/${home.id}/invites`, headers: json });
    expect(inv.statusCode).toBe(201);
    const list = (await app.inject({ method: 'POST', url: '/lists', headers: h, payload: { householdId: home.id, name: 'x' } })).json();
    const item = (await app.inject({ method: 'POST', url: `/lists/${list.id}/items`, headers: h, payload: { name: 'Pan' } })).json();
    const del = await app.inject({ method: 'DELETE', url: `/items/${item.id}`, headers: json });
    expect(del.statusCode).toBe(204);
    const detail = (await app.inject({ method: 'GET', url: `/lists/${list.id}`, headers: h })).json();
    expect(detail.items).toHaveLength(0);
  });

  it('rejects an invalid or unknown invite code', async () => {
    const h = await signup('Nope');
    const res = await app.inject({ method: 'POST', url: '/households/join', headers: h, payload: { code: 'ZZZZZZZZ' } });
    expect(res.statusCode).toBe(404);
  });

  it('lets members update the household size', async () => {
    const h = await signup('Familia');
    const [home] = (await app.inject({ method: 'GET', url: '/households', headers: h })).json();
    const res = await app.inject({ method: 'PATCH', url: `/households/${home.id}`, headers: h, payload: { size: 4 } });
    expect(res.json().size).toBe(4);
    const other = await signup('Intruso');
    const denied = await app.inject({ method: 'PATCH', url: `/households/${home.id}`, headers: other, payload: { size: 9 } });
    expect(denied.statusCode).toBe(404);
  });
});
