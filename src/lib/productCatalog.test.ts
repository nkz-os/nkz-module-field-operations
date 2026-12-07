import { describe, expect, it } from 'vitest';
import {
  optionValue, pickedOption, productInputChange, productsFrom, searchParams, type CatalogProduct,
} from './productCatalog';
import { loadProducts } from '../hooks/useProductSearch';

const A: CatalogProduct = { name: 'PRODUCTO A', registry: 'ES-00001', substance: 'glifosato 36%' };
const B: CatalogProduct = { name: 'PRODUCTO B', registry: '25123', substance: '' };

describe('searchParams', () => {
  it('nothing to search under two characters', () => {
    expect(searchParams({ query: '' })).toBeNull();
    expect(searchParams({ query: ' a ' })).toBeNull();
  });
  it('the trimmed text, a limit of 20 and the chosen crop', () => {
    expect(searchParams({ query: ' gl ', cropId: 'urn:ngsi-ld:AgriCrop:acme:c1' })?.toString())
      .toBe('q=gl&limit=20&crop_id=urn%3Angsi-ld%3AAgriCrop%3Aacme%3Ac1');
  });
  it('no crop chosen: no crop filter', () => {
    expect(searchParams({ query: 'gl', cropId: '' })?.toString()).toBe('q=gl&limit=20');
  });
});

describe('productsFrom', () => {
  it('reads name, number and substance; drops rows without name or number and repeats', () => {
    const body = [
      { nombre_comercial: 'PRODUCTO A', numero_registro: 'ES-00001', ingrediente_activo: 'glifosato 36%' },
      { nombre_comercial: 'PRODUCTO A bis', numero_registro: 'ES-00001' },
      { nombre_comercial: '', numero_registro: 'ES-00002' },
      { nombre_comercial: 'SIN NUMERO' },
      { nombre_comercial: 'PRODUCTO B', numero_registro: 25123 },
      null, 'x',
      { nombre_comercial: ' PRODUCTO B ', numero_registro: ' 25123 ' },
    ];
    expect(productsFrom(body)).toEqual([A, B]);
  });
  it('never more than 20, whatever the backend answers', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ nombre_comercial: `P${i}`, numero_registro: `ES-${i}` }));
    expect(productsFrom(many)).toHaveLength(20);
  });
  it('anything but a list is no product', () => {
    expect(productsFrom({ detail: 'x' })).toEqual([]);
    expect(productsFrom(null)).toEqual([]);
  });
});

describe('picking a product', () => {
  const none = { productName: '', productRegistryRef: '' };
  it('an exact option fills the name and the number together', () => {
    expect(optionValue(A)).toBe('PRODUCTO A · ES-00001 · glifosato 36%');
    expect(optionValue(B)).toBe('PRODUCTO B · 25123');
    expect(productInputChange('PRODUCTO A · ES-00001 · glifosato 36%', [A, B], none, null))
      .toEqual({ fields: { productName: 'PRODUCTO A', productRegistryRef: 'ES-00001' }, filled: A });
    expect(productInputChange('PRODUCTO B · 25123', [A, B], none, null).fields)
      .toEqual({ productName: 'PRODUCTO B', productRegistryRef: '25123' });
  });
  it('typed text that only looks like an option is free text', () => {
    expect(pickedOption('PRODUCTO A · ES-00009', [A])).toBeNull();
    expect(pickedOption('PRODUCTO A', [A])).toBeNull();
    expect(pickedOption('PRODUCTO A · ES-00001', [A])).toBeNull();
    expect(productInputChange('PRODUCTO A · ES-00009', [A], none, null).fields)
      .toEqual({ productName: 'PRODUCTO A · ES-00009', productRegistryRef: '' });
  });
  it('the picked name stays with its number', () => {
    const picked = { productName: 'PRODUCTO A', productRegistryRef: 'ES-00001' };
    expect(productInputChange('PRODUCTO A', [A], picked, A))
      .toEqual({ fields: picked, filled: A });
  });
  it('moving the name away from a picked product clears the number the picker filled', () => {
    const picked = { productName: 'PRODUCTO A', productRegistryRef: 'ES-00001' };
    expect(productInputChange('PRODUCTO AX', [A], picked, A))
      .toEqual({ fields: { productName: 'PRODUCTO AX', productRegistryRef: '' }, filled: null });
  });
  it('a number typed by hand is never cleared', () => {
    const typed = { productName: 'MI PRODUCTO', productRegistryRef: 'ES-00777' };
    expect(productInputChange('OTRO', [A], typed, null).fields)
      .toEqual({ productName: 'OTRO', productRegistryRef: 'ES-00777' });
    // Picked first, then the number edited by hand: the hand-typed one stays.
    const edited = { productName: 'PRODUCTO A', productRegistryRef: 'ES-00777' };
    expect(productInputChange('OTRO', [A], edited, A).fields)
      .toEqual({ productName: 'OTRO', productRegistryRef: 'ES-00777' });
  });
});

describe('loadProducts', () => {
  const answer = (status: number, body: unknown) => async () =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  it('asks the field-operations bridge and reads the products', async () => {
    const urls: string[] = [];
    const f = async (url: string) => {
      urls.push(url);
      return answer(200, [{ nombre_comercial: 'PRODUCTO A', numero_registro: 'ES-00001', ingrediente_activo: 'glifosato 36%' }])();
    };
    expect(await loadProducts('q=pr&limit=20', f)).toEqual([A]);
    expect(urls[0]).toMatch(/\/api\/field-operations\/cue\/productos-autorizados\?q=pr&limit=20$/);
  });
  it('a failure is an empty list, never an error', async () => {
    const down = async () => { throw new Error('network'); };
    const listed = [{ nombre_comercial: 'PRODUCTO A', numero_registro: 'ES-00001' }];
    for (const f of [answer(502, listed), answer(404, listed), answer(200, { detail: 'x' }), down]) {
      expect(await loadProducts('q=pr', f)).toEqual([]);
    }
  });
});
