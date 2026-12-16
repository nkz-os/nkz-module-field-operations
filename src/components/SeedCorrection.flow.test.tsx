// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const roles = { allowed: true };
vi.mock('@nekazari/sdk', () => {
  const t = (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k);
  const translation = { t, i18n: { language: 'es' } };
  const auth = { hasAnyRole: () => roles.allowed, user: { roles: [] } };
  return { useTranslation: () => translation, useAuth: () => auth };
});

import OperationDetail from './OperationDetail';
import { normalizeOperation } from '../lib/normalizeOperation';

const PARCEL = 'urn:ngsi-ld:AgriParcel:acme:p1';
const SOWING = 'urn:ngsi-ld:AgriParcelOperation:acme:s1';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const read = `/operations/${encodeURIComponent(SOWING)}/treated-seed`;
const correct = `/operations/${encodeURIComponent(SOWING)}/treated-seed-correction`;

let calls: { url: string; body: Record<string, unknown> | null }[];
let answers: Record<string, Response[]>;
let root: Root;
let host: HTMLDivElement;

async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
  for (const [suffix, queue] of Object.entries(answers)) {
    if (url.endsWith(suffix) && queue.length) return queue.shift()!;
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
  const field = el<HTMLInputElement>(id)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const sowing = (status = 'completed') => normalizeOperation({
  id: SOWING, type: 'AgriParcelOperation', operationType: { type: 'Property', value: 'sowing' },
  status: { type: 'Property', value: status }, hasAgriParcel: { type: 'Relationship', object: PARCEL },
});

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  roles.allowed = true;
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

async function show(operation = sowing(), onSaved = vi.fn()) {
  await act(async () => {
    root.render(<OperationDetail parcel="Soto Alto" operation={operation} onClose={() => {}} onSaved={onSaved} />);
  });
  await settle();
  return onSaved;
}

describe('correct the treated seed of a completed sowing', () => {
  it('opens on what the sowing has, sends the complete list with the reason, and says what changed', async () => {
    answers[read] = [json({ batch: 'L-1', quantity: 180, treatedSeed: [
      { name: 'SYSTIVA', registryNumber: '25874' }, { name: 'Casero', registryNumber: null }] })];
    answers[correct] = [json({ changed: ['batch'], uses: [{ action: 'removed', cue: 'withdrawn' }],
      sprayings: [{ cue: 'rebuilt' }], notInCatalogue: [] })];
    const onSaved = await show();
    await click('seed-correction-open');
    expect(el<HTMLInputElement>('seed-correction-product-0')!.value).toBe('SYSTIVA');
    expect(el<HTMLInputElement>('seed-correction-product-0-number')!.value).toBe('25874');
    expect(el<HTMLInputElement>('seed-correction-product-1')!.value).toBe('Casero');
    expect(el<HTMLInputElement>('seed-correction-batch')!.value).toBe('L-1');
    await put('seed-correction-batch', 'L-2');
    await click('seed-correction-save');
    expect(calls.filter((c) => c.url.endsWith(correct))).toHaveLength(0);  // no reason: nothing sent
    expect(host.textContent).toContain('seedCorrection.reasonRequired');
    await put('seed-correction-reason', 'lote mal');
    await click('seed-correction-save');
    const sent = calls.filter((c) => c.url.endsWith(correct));
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ reason: 'lote mal', batch: 'L-2', quantity: 180,
      treatedSeed: [{ name: 'SYSTIVA', registryNumber: '25874' }, { name: 'Casero' }] });
    expect(host.textContent).toContain('seedCorrection.done.saved');
    expect(host.textContent).toContain('seedCorrection.done.sprayings:{"count":1}');
    expect(onSaved).toHaveBeenCalled();
    // The module base is not repeated in the path (it reached the server as a 404).
    expect(calls.every((c) => !c.url.includes('/api/field-operations/api/field-operations'))).toBe(true);
    expect(calls.some((c) => c.url.endsWith(`/api/field-operations${read}`))).toBe(true);
  });

  it('a refusal keeps the form open and says why', async () => {
    answers[read] = [json({ batch: 'L-1', quantity: 180, treatedSeed: [{ name: 'SYSTIVA', registryNumber: '25874' }] })];
    answers[correct] = [json({ detail: { code: 'record_in_submission' } }, 409)];
    const onSaved = await show();
    await click('seed-correction-open');
    await put('seed-correction-reason', 'r');
    await click('seed-correction-save');
    expect(host.textContent).toContain('seedCorrection.error.record_in_submission');
    expect(el('seed-correction-save')).not.toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('never opens on a list it could not read (a product would be dropped)', async () => {
    answers[read] = [json({ detail: { code: 'crop_data_unavailable' } }, 503)];
    await show();
    await click('seed-correction-open');
    expect(host.textContent).toContain('seedCorrection.error.notLoaded');
    expect(el('seed-correction-save')).toBeNull();
  });

  it('is offered only on a completed sowing, to who may correct', async () => {
    await show(sowing('cancelled'));
    expect(el('seed-correction-open')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    roles.allowed = false;
    await show();
    expect(el('seed-correction-open')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    roles.allowed = true;
    await show();
    expect(el('seed-correction-open')).not.toBeNull();
  });
});
