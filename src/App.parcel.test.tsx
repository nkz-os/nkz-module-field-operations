// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real English strings; loaded after the mock, which i18n.ts imports too.
const strings = vi.hoisted(() => ({ en: {} as any }));
vi.mock('@nekazari/sdk', () => {
  const t = (key: string, opts: Record<string, unknown> = {}) => {
    const s = key.split('.').reduce<any>((o, k) => o?.[k], strings.en);
    return typeof s === 'string' ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(opts[k])) : key;
  };
  return { i18n: null, useTranslation: () => ({ t }), useAuth: () => ({ hasAnyRole: () => false }) };
});

import { resources } from './i18n';
import App from './App';

strings.en = resources.en;

const TYPES = ['sowing', 'irrigation', 'fertilization', 'spraying', 'tillage', 'harvesting', 'haymaking', 'baling', 'scouting'];
const P = 'urn:ngsi-ld:AgriParcel:acme:';
const op = (id: string, operationType: string, over: Record<string, unknown> = {}) => ({
  id: `urn:ngsi-ld:AgriParcelOperation:acme:${id}`, type: 'AgriParcelOperation',
  operationType, status: 'completed', workOrder: 'REG-2026-12-08', refAgriParcel: `${P}p1`, ...over,
});

let operations: unknown[];
let parcels: () => Promise<Response>;
let parcelReads: number;
let root: Root;
let host: HTMLDivElement;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
// An unreadable parcel: the recording forms leave it out, an operation may still point at it.
const twoParcels = async () => json({ parcels: [
  { id: `${P}p1`, name: 'North field', area: 1, readable: false, cycles: [] },
  { id: `${P}p2`, name: null, area: 1, readable: true, cycles: [] },
] });

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  operations = [];
  parcels = twoParcels;
  parcelReads = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/parcels')) { parcelReads += 1; return parcels(); }
    if (url.includes('/operations?')) return json({ operations });
    return json({}, 404);
  }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const click = async (el: Element | null | undefined) => {
  act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await flush();
};
async function history() {
  act(() => root.render(<App />));
  await flush();
  await click(host.querySelector('#field-ops-tab-history'));
}
const card = (id: string) => host.querySelector(`#op-card-${id}`)!;
const table = () => click([...host.querySelectorAll('button')].find((b) => b.textContent === '📊'));
const cell = () => {
  const i = [...host.querySelectorAll('th')].findIndex((th) => th.textContent === 'Parcel');
  return host.querySelectorAll('tbody tr td')[i]?.textContent;
};

describe('the parcel of an operation', () => {
  it.each(TYPES)('%s: in the card, in the table and in the detail', async (type) => {
    operations = [op('o1', type)];
    await history();
    expect(card('o1').textContent).toContain('North field');
    expect(card('o1').getAttribute('aria-label')).toContain('North field');
    await click(card('o1'));
    expect(host.querySelector('#operation-parcel')?.textContent).toContain('North field');
    await table();
    expect(cell()).toBe('North field');
  });

  it('is read once, however many operations there are', async () => {
    operations = TYPES.map((type, i) => op(`o${i}`, type));
    await history();
    expect(host.textContent!.split('North field')).toHaveLength(TYPES.length + 1);
    expect(parcelReads).toBe(1);
  });

  it.each([
    ['has no name', `${P}p2`, 'Unnamed parcel (p2)'],
    ['is not in the list', `${P}gone`, 'Unknown parcel (gone)'],
    ['was never recorded', undefined, 'No parcel recorded'],
  ])('that %s says so and keeps the operation', async (_, refAgriParcel, text) => {
    operations = [op('o1', 'tillage', { refAgriParcel })];
    await history();
    expect(card('o1').textContent).toContain(text);
    await table();
    expect(cell()).toBe(text);
  });

  it('several parcels are all named', async () => {
    operations = [op('o1', 'tillage', { refAgriParcel: [`${P}p1`, `${P}p2`] })];
    await history();
    expect(card('o1').textContent).toContain('North field, Unnamed parcel (p2)');
  });

  it.each([
    ['an error', async () => json({}, 503)],
    ['no connection', async () => { throw new Error('offline'); }],
    ['an unexpected answer', async () => json({})],
  ])('after %s it says the name is unavailable; refresh reads it again', async (_, failing) => {
    parcels = failing;
    operations = [op('o1', 'spraying')];
    await history();
    expect(card('o1').textContent).toContain('Parcel name unavailable (p1)');
    parcels = twoParcels;
    await click(host.querySelector('#field-ops-refresh'));
    expect(card('o1').textContent).toContain('North field');
    parcels = failing;  // a failed read again keeps the names already known
    await click(host.querySelector('#field-ops-refresh'));
    expect(card('o1').textContent).toContain('North field');
  });

  it('the operations do not wait for the names', async () => {
    parcels = () => new Promise(() => {});
    operations = [op('o1', 'sowing')];
    await history();
    expect(card('o1').textContent).toContain('Loading parcel…');
  });
});

describe('the product of an operation', () => {
  it('tells apart two sprayings of the same day and parcel', async () => {
    operations = [op('o1', 'spraying', { productName: 'Product A' }), op('o2', 'spraying', { productName: 'Product B' })];
    await history();
    expect(card('o1').textContent).toContain('Product A');
    expect(card('o2').textContent).toContain('Product B');
  });

  it('shows the fertilizer', async () => {
    operations = [op('o1', 'fertilization', { fertilizerType: 'Urea' })];
    await history();
    expect(card('o1').textContent).toContain('Urea');
  });
});
