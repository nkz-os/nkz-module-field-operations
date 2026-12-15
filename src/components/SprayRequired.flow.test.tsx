// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@nekazari/sdk', () => {
  const t = (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k);
  const translation = { t, i18n: { language: 'es' } };  // stable: the record form reloads when i18n changes
  const auth = { hasAnyRole: () => false, user: { roles: [] } };
  return { useTranslation: () => translation, useAuth: () => auth };
});

import RecordSprayingModal from './RecordSprayingModal';
import OperationDetail from './OperationDetail';
import { normalizeOperation } from '../lib/normalizeOperation';

const PARCEL = 'urn:ngsi-ld:AgriParcel:acme:p1';
const REF = 'urn:nkz:cue:acme:aplicador:4';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let calls: { url: string; body: Record<string, unknown> | null }[];
/** installed: the platform's answer (null = it does not answer); applicators: the CUE list (null = unreadable). */
let platform: { installed: boolean | null; applicators: unknown[] | null };
let root: Root;
let host: HTMLDivElement;

async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
  if (url.endsWith('/cue/installed')) return platform.installed === null ? json({}, 503) : json({ installed: platform.installed });
  if (url.endsWith('/aplicadores-ropo')) return platform.applicators ? json(platform.applicators) : json({}, 502);
  if (url.endsWith('/equipos-roma')) return json([]);
  if (url.endsWith('/parcels')) return json({ parcels: [{ id: PARCEL, name: 'Soto Alto', area: 3, readable: true, cycles: [] }] });
  if (url.includes('/standing-crops')) return json({ date: 'x', timeZone: 'Europe/Madrid', crops: [] });
  if (url.endsWith('/operations/record')) return json({ operation_id: 'urn:o' }, 201);
  if (url.endsWith('/complete')) return json({});
  return json({}, 404);
}

const el = <T extends HTMLElement>(id: string) => host.querySelector<T>(`#${id}`);
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 20)); });
async function click(id: string) {
  await act(async () => { el(id)!.click(); });
  await settle();
}
async function put(id: string, value: string) {
  const field = el<HTMLInputElement | HTMLSelectElement>(id)!;
  const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}
const posted = (suffix: string) => calls.filter((c) => c.url.endsWith(suffix) && c.body).map((c) => c.body!);
const ANA = { ref: REF, nombre: 'Ana', numero_carne_ropo: 'NA-1' };

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  calls = [];
  platform = { installed: true, applicators: [ANA] };
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('record a spraying', () => {
  async function open() {
    await act(async () => { root.render(<RecordSprayingModal onClose={() => {}} onRecorded={() => {}} />); });
    await settle();
    await put('spray-record-parcel', PARCEL);
    await settle();
    await put('spray-record-product', 'Producto A');
    await put('spray-record-registry', 'ES-00001');
    await put('spray-record-rate', '1,5');
    await put('spray-record-unit', 'L/ha');
    await put('spray-treated-area', '2');
  }
  const ready = () => !el<HTMLButtonElement>('spray-record-submit')!.disabled;

  it('with CUE: waits for pest and applicator, never for equipment', async () => {
    await open();
    expect(ready()).toBe(false);
    await put('spray-record-target', 'Oidio');
    expect(ready()).toBe(false);
    await put('spray-record-applicator', REF);
    expect(ready()).toBe(true);
    expect(host.textContent).toContain('sprayLegal.equipmentMissing');
    await click('spray-record-submit');
    expect(posted('/operations/record')).toEqual([expect.objectContaining({ target: 'Oidio', hasOperator: REF })]);
  });

  it('with CUE and an unreadable applicator list: says so and saves without one', async () => {
    platform.applicators = null;
    await open();
    expect(host.textContent).toContain('sprayLegal.mastersUnavailable');
    await put('spray-record-target', 'Oidio');
    expect(ready()).toBe(true);
    await click('spray-record-submit');
    expect(posted('/operations/record')[0]).not.toHaveProperty('hasOperator');
  });

  it('with CUE and no applicator yet: held, and the list is read again without losing the form', async () => {
    platform.applicators = [];
    await open();
    await put('spray-record-target', 'Oidio');
    expect(ready()).toBe(false);
    platform.applicators = [ANA];
    const again = [...host.querySelectorAll('button')].find((b) => b.textContent === 'sprayLegal.reloadMasters')!;
    await act(async () => { again.click(); });
    await settle();
    expect(el<HTMLInputElement>('spray-record-product')!.value).toBe('Producto A');
    await put('spray-record-applicator', REF);
    expect(ready()).toBe(true);
  });

  it.each<[boolean | null, string]>([[false, 'without CUE'], [null, 'when it cannot be told']])('installed %s (%s): asks for what it always did', async (installed, _why) => {
    platform = { installed, applicators: null };
    await open();
    expect(ready()).toBe(true);
    expect(host.textContent).toContain('sprayLegal.mastersUnavailable');
    expect(host.textContent).not.toContain('sprayLegal.equipmentMissing');
  });
});

describe('complete a spraying', () => {
  async function open(stored: Record<string, unknown> = {}) {
    const operation = normalizeOperation({ id: 'urn:ngsi-ld:AgriParcelOperation:acme:o1', type: 'AgriParcelOperation',
      operationType: 'spraying', status: 'incomplete', hasAgriParcel: PARCEL, productName: 'Producto A', productRate: 1.5,
      productRateUnit: 'L/ha', ...stored } as never);
    await act(async () => { root.render(<OperationDetail operation={operation} onClose={() => {}} onSaved={() => {}} />); });
    await settle();
    await put('spray-treated-area', '2');
    const registry = [...host.querySelectorAll('label')].find((l) => l.textContent?.startsWith('fields.productRegistryRef'))!.querySelector('input')!;
    registry.id = 'registry';
    await put('registry', 'ES-00001');
  }
  const ready = () => !el<HTMLButtonElement>('operation-complete-btn')!.disabled;

  it('with CUE: asks for both, and sends them', async () => {
    await open();
    expect(ready()).toBe(false);
    await put('spray-complete-target', 'Oidio');
    await put('spray-complete-applicator', REF);
    expect(ready()).toBe(true);
    await click('operation-complete-btn');
    expect(posted('/complete')).toEqual([expect.objectContaining({ target: 'Oidio', hasOperator: REF })]);
  });

  it('does not ask again for what the operation already states, and shows it', async () => {
    await open({ target: 'Oidio', hasOperator: { type: 'Relationship', object: REF } });
    expect(ready()).toBe(true);
    expect(el<HTMLSelectElement>('spray-complete-applicator')!.value).toBe(REF);
  });

  it('without CUE: as before', async () => {
    platform = { installed: false, applicators: null };
    await open();
    expect(ready()).toBe(true);
  });
});
