// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@nekazari/sdk', () => {
  const t = (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k);
  const translation = { t, i18n: { language: 'es' } };
  const auth = { hasAnyRole: () => false, user: { roles: [] } };
  return { useTranslation: () => translation, useAuth: () => auth };
});

const PARCEL = 'urn:ngsi-ld:AgriParcel:acme:p1';
const CROP = 'urn:ngsi-ld:AgriCrop:acme:c1';
const CATALOGUE = { formato: 1, version: 'v1', fecha_mapa: '2026-12-11', fuente: 'MAPA', productos: [
  ['ES-00001', 'PRODUCTO A', 'SUSTANCIA X', 'autorizado', null, null],
  ['12345', 'PRODUCTO B', 'SUSTANCIA X', 'autorizado', null, null],
  ['11111', 'PRODUCTO C', null, 'cancelado', null, '2018-04-30']] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let calls: { url: string; body: Record<string, unknown> | null }[];
let catalogueDown: boolean;
let root: Root;
let host: HTMLDivElement;

async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
  if (url.includes('/cue/catalogo/cobertura')) return json({ version: 'v1', cultivo_reconocido: true, autorizados: ['12345'], dudosos: [] });
  if (url.includes('/cue/catalogo')) return catalogueDown ? json({}, 502) : json(CATALOGUE);
  if (url.includes('/recent-products')) return json({ kind: 'spraying', products: [{ name: 'Producto C', registryRef: '11111' }] });
  if (url.endsWith('/cue/installed')) return json({ installed: false });
  if (url.endsWith('/parcels')) return json({ parcels: [{ id: PARCEL, name: 'Soto Alto', area: 3, readable: true, cycles: [{
    crop_id: 'c1', species: 'TRZAX', role: 'main_crop', variety: 'KWS', campaign_label: 2027,
    start: { date: '2026-11-01', provenance: 'planned' }, end: { date: null, provenance: null }, can_sow: true, can_harvest: false }] }] });
  if (url.includes('/standing-crops')) return json({ date: 'x', timeZone: 'Europe/Madrid', crops: [{ crop_id: CROP, species: 'TRZAX', role: 'main_crop', name: 'Trigo' }] });
  if (url.endsWith('/operations/record')) return json({ operation_id: 'urn:o' }, 201);
  if (url.endsWith('/complete')) return json({});
  return json({}, 404);
}

const el = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[id="${id}"]`);
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 20)); });
async function put(id: string, value: string) {
  const field = el<HTMLInputElement | HTMLSelectElement>(id)!;
  const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}
const click = async (target: HTMLElement) => { await act(async () => { target.click(); }); await settle(); };
const groups = () => [...host.querySelectorAll('[role=listbox] [role=group]')].map((g) => g.getAttribute('aria-label')!.split('.').pop());
const option = (number: string) => [...host.querySelectorAll<HTMLElement>('[role=option]')].find((o) => o.textContent!.includes(number))!;
const sent = (suffix: string) => calls.filter((c) => c.url.endsWith(suffix) && c.body).map((c) => c.body!);
const asked = (part: string) => calls.filter((c) => c.url.includes(part)).map((c) => c.url);

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetModules();  // the catalogue is shared by the whole page: each test starts without it
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  calls = [];
  catalogueDown = false;
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  Element.prototype.scrollIntoView = () => {};
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const render = async (node: React.ReactNode) => { await act(async () => { root.render(node); }); await settle(); };

describe('record a spraying', () => {
  async function open() {
    const { default: RecordSprayingModal } = await import('./RecordSprayingModal');
    await render(<RecordSprayingModal onClose={() => {}} onRecorded={() => {}} />);
    await put('spray-record-parcel', PARCEL);
    await settle();
  }
  async function submit() {
    await put('spray-record-rate', '1,5');
    await put('spray-record-unit', 'L/ha');
    await put('spray-treated-area', '2');
    await click(el('spray-record-submit')!);
    return sent('/operations/record');
  }

  it('offers the used, then the authorised for the crop, and sends the name and number chosen', async () => {
    await open();
    await put('spray-record-product', 'producto');
    expect(groups()).toEqual(['used', 'crop', 'unlisted']);
    expect(asked('/cobertura')).toEqual([expect.stringContaining(`crop_id=${encodeURIComponent(CROP)}`)]);
    await click(option('12345'));
    expect(await submit()).toEqual([expect.objectContaining({ productName: 'PRODUCTO B', productRegistryRef: '12345' })]);
  });

  it('without the catalogue it says so and the product can be typed', async () => {
    catalogueDown = true;
    await open();
    expect(host.textContent).toContain('productPicker.failed');
    await put('spray-record-product', 'Casero');
    expect(host.textContent).not.toContain('productPicker.none');
    await put('spray-record-product-number', 'FR-1');
    expect(await submit()).toEqual([expect.objectContaining({ productName: 'Casero', productRegistryRef: 'FR-1' })]);
  });
});

describe('complete a spraying', () => {
  async function open(stored: Record<string, unknown>) {
    const { default: OperationDetail } = await import('./OperationDetail');
    const { normalizeOperation } = await import('../lib/normalizeOperation');
    const operation = normalizeOperation({ id: 'urn:ngsi-ld:AgriParcelOperation:acme:o1', type: 'AgriParcelOperation',
      operationType: 'spraying', status: 'incomplete', hasAgriParcel: PARCEL, productRate: 1.5, productRateUnit: 'L/ha', ...stored } as never);
    await render(<OperationDetail operation={operation} onClose={() => {}} onSaved={() => {}} />);
    await put('spray-treated-area', '2');
  }
  const complete = async () => { await click(el('operation-complete-btn')!); return sent('/complete'); };

  it('opens on the product the operation names', async () => {
    await open({ productName: 'Producto A', productRegistryRef: 'ES-00001' });
    expect(el('spray-complete-product')!.textContent).toContain('ES-00001');
    expect(await complete()).toEqual([expect.objectContaining({ productName: 'Producto A', productRegistryRef: 'ES-00001' })]);
  });

  it('another name never goes with the number of the stored product', async () => {
    await open({ productName: 'Casero', productRegistryRef: '999' });
    await put('spray-complete-product', 'Otro');
    await act(async () => { el('spray-complete-product')!.blur(); });
    expect(el<HTMLInputElement>('spray-complete-product-number')!.value).toBe('');
    expect(el<HTMLButtonElement>('operation-complete-btn')!.disabled).toBe(true);
  });
});

describe('treated seed', () => {
  it('asks for neither the products of the crop nor the sprayings used', async () => {
    const { default: RecordOperationModal } = await import('./RecordOperationModal');
    await render(<RecordOperationModal kind="sowing" onClose={() => {}} onRecorded={() => {}} />);
    await put('record-crop', 'c1');
    await click(el('record-seed-treated')!);
    await put('record-seed-product-0', 'producto');
    expect(groups()).toEqual(['authorised', 'retired']);
    expect([...asked('/cobertura'), ...asked('/recent-products')]).toEqual([]);
  });
});
