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

import RecordOperationModal from './RecordOperationModal';
import OperationDetail from './OperationDetail';
import { normalizeOperation } from '../lib/normalizeOperation';
import { localToday as localDay } from './RecordOperationModal';

const PARCEL = 'urn:ngsi-ld:AgriParcel:acme:p1';
const SOWING = 'urn:ngsi-ld:AgriParcelOperation:acme:s1';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let calls: { url: string; body: Record<string, unknown> | null }[];
let answers: Record<string, Response[]>;
let root: Root;
let host: HTMLDivElement;

async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
  for (const [suffix, queue] of Object.entries(answers)) {
    if (url.endsWith(suffix) && queue.length) return queue.shift()!;
  }
  if (url.endsWith('/parcels')) {
    return json({ parcels: [{ id: PARCEL, name: 'Soto Alto', area: 3, readable: true, cycles: [{
      crop_id: 'c1', species: 'TRZAX', role: 'main_crop', variety: 'KWS', campaign_label: 2027,
      start: { date: '2026-11-01', provenance: 'planned' }, end: { date: null, provenance: null },
      can_sow: true, can_harvest: false }] }] });
  }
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
async function fillSeed(prefix: string) {
  await click(`${prefix}-treated`);
  await put(`${prefix}-product-0`, 'HILEO NT');
  await put(`${prefix}-product-0-number`, 'ES-00599');
  await put(`${prefix}-batch`, 'L-7');
  await put(`${prefix}-quantity`, '180');
}
const posts = (suffix: string) => calls.filter((c) => c.url.endsWith(suffix) && c.body);

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  calls = [];
  answers = {};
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

describe('record a sowing with treated seed', () => {
  async function open(onRecorded = vi.fn()) {
    await act(async () => {
      root.render(<RecordOperationModal kind="sowing" onClose={() => {}} onRecorded={onRecorded} />);
    });
    await settle();
    await put('record-crop', 'c1');
    await put('record-seeding-rate', '180');
    await fillSeed('record-seed');
    return onRecorded;
  }

  it('a failed first send, sent again with the same client_id, ends as a success', async () => {
    const ok = { operation_id: SOWING, operation_type: 'sowing', parcel_id: PARCEL, crop_id: 'c1', duplicate: true,
      date: localDay(),
      treatedSeed: { uses: [{ operation_id: `${SOWING}-seed-es-00599`, registration: { status: 'registered' } }],
        notInCatalogue: [] } };
    answers['/operations/record'] = [json({ detail: { code: 'treated_seed_not_saved', operation_id: SOWING } }, 503),
      json(ok, 200)];
    const onRecorded = await open();
    await click('record-submit');
    expect(host.textContent).toContain('seed.error.treated_seed_not_saved');
    await click('record-submit');
    const [first, second] = posts('/operations/record');
    expect(first.body!.client_id).toBeTruthy();
    expect(second.body!.client_id).toBe(first.body!.client_id);
    expect(first.body).toMatchObject({ batch: 'L-7', quantity: 180,
      treatedSeed: [{ name: 'HILEO NT', registryNumber: 'ES-00599' }] });
    await settle();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(onRecorded).toHaveBeenCalledWith(expect.stringContaining('record.successSowing'));
  });

  it('a resend after the date changed is not reported as the new record', async () => {
    answers['/operations/record'] = [json({ detail: { code: 'treated_seed_not_saved' } }, 503),
      json({ operation_id: SOWING, parcel_id: PARCEL, crop_id: null, date: '2026-11-01', duplicate: true,
        treatedSeed: { uses: [], notInCatalogue: [] } }, 200)];
    const onRecorded = await open();
    await click('record-submit');
    await click('record-submit');
    expect(host.textContent).toContain('seed.error.changedAfterSave');
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it('an answer that drops the treated seed (older server) is an error, not a success', async () => {
    answers['/operations/record'] = [json({ operation_id: SOWING, crop_id: 'c1', parcel_id: PARCEL }, 201)];
    const onRecorded = await open();
    await click('record-submit');
    expect(host.textContent).toContain('seed.error.notSupported');
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it('a sowing without treated seed sends no client_id and no seed keys', async () => {
    await act(async () => {
      root.render(<RecordOperationModal kind="sowing" onClose={() => {}} onRecorded={() => {}} />);
    });
    await settle();
    await put('record-crop', 'c1');
    await put('record-seeding-rate', '180');
    answers['/operations/record'] = [json({ operation_id: SOWING, crop_id: 'c1', parcel_id: PARCEL }, 201)];
    await click('record-submit');
    const body = posts('/operations/record')[0].body!;
    expect(body.client_id).toBeUndefined();
    expect(body.treatedSeed).toBeUndefined();
    expect(host.textContent).not.toContain('seed.error');
  });
});

describe('complete a planned sowing with treated seed', () => {
  const planned = () => normalizeOperation({
    id: SOWING, type: 'AgriParcelOperation', operationType: { type: 'Property', value: 'sowing' },
    status: { type: 'Property', value: 'in_progress' }, hasAgriParcel: { type: 'Relationship', object: PARCEL },
  });
  async function open(onClose = vi.fn(), onSaved = vi.fn()) {
    await act(async () => {
      root.render(<OperationDetail parcel="Soto Alto" operation={planned()} onClose={onClose} onSaved={onSaved} />);
    });
    await settle();
    await fillSeed('complete-seed');
    return { onClose, onSaved };
  }
  const added = `/operations/${encodeURIComponent(SOWING)}/treated-seed`;
  const completed = `/operations/${encodeURIComponent(SOWING)}/complete`;

  it('completes with lot and kg, then adds the products; a failure offers the retry, which ends it', async () => {
    answers[completed] = [json({})];
    answers[added] = [json({ detail: { code: 'treated_seed_not_saved' } }, 503),
      json({ operation_id: SOWING, treatedSeed: { uses: [{ operation_id: 'u', registration: { status: 'registered' } }],
        notInCatalogue: [] } })];
    const { onClose, onSaved } = await open();
    await click('operation-complete-btn');
    const complete = posts(completed)[0].body!;
    expect(complete).toMatchObject({ batch: 'L-7', quantity: 180 });
    expect(complete.treatedSeed).toBeUndefined();
    expect(onSaved).toHaveBeenCalled();
    expect(posts(added)[0].body).toEqual({ treatedSeed: [{ name: 'HILEO NT', registryNumber: 'ES-00599' }] });
    expect(host.textContent).toContain('seed.error.treated_seed_not_saved');
    expect(onClose).not.toHaveBeenCalled();
    await click('operation-seed-retry-btn');
    expect(posts(added)).toHaveLength(2);
    expect(el('operation-seed-retry-btn')).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });

  it('a server without the route says so and never closes as if saved', async () => {
    answers[completed] = [json({})];
    answers[added] = [json({ detail: 'Not Found' }, 404)];
    const { onClose } = await open();
    await click('operation-complete-btn');
    expect(host.textContent).toContain('seed.error.notSupported');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a missing operation says so, not «server too old»', async () => {
    answers[completed] = [json({})];
    answers[added] = [json({ detail: 'Operation not found: x' }, 404)];
    await open();
    await click('operation-complete-btn');
    expect(host.textContent).toContain('Operation not found: x');
    expect(host.textContent).not.toContain('seed.error.notSupported');
  });

  it('a number kept with a notice is shown before closing', async () => {
    answers[completed] = [json({})];
    answers[added] = [json({ treatedSeed: { uses: [{ operation_id: 'u', registration: { status: 'registered' } }],
      notInCatalogue: ['ES-00599'] } })];
    const { onClose } = await open();
    await click('operation-complete-btn');
    expect(host.textContent).toContain('seed.notInCatalogue');
    expect(onClose).not.toHaveBeenCalled();
  });
});
