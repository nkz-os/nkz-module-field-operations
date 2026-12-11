// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let manager = false;
vi.mock('@nekazari/sdk', () => {
  const t = (k: string) => k;
  return { useTranslation: () => ({ t }), useAuth: () => ({ hasAnyRole: () => manager }) };
});

import OperationDetail from './OperationDetail';
import { normalizeOperation } from '../lib/normalizeOperation';

const ID = 'urn:ngsi-ld:AgriParcelOperation:acme:o1';
let held: Record<string, string>;
let posted: Record<string, unknown>[];
let answer: { status: number; body: unknown };
let root: Root;
let host: HTMLDivElement;

const entity = () => ({
  id: ID, type: 'AgriParcelOperation',
  operationType: { type: 'Property', value: 'spraying' }, status: { type: 'Property', value: 'completed' },
  ...Object.fromEntries(Object.entries(held).map(([k, value]) => [k, { type: 'Property', value }])),
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  if (url.endsWith('/spray-assessment')) {
    const body = JSON.parse(String(init?.body));
    posted.push(body);
    if (answer.status === 200) Object.assign(held, body);
    return json(answer.body, answer.status);
  }
  if (url.endsWith(`/operations/${encodeURIComponent(ID)}`)) return json(entity());
  return json([]);
}

const el = <T extends HTMLElement>(id: string) => host.querySelector<T>(`#${id}`);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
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
async function mount() {
  await act(async () => {
    root.render(<OperationDetail parcel="North field" operation={normalizeOperation(entity())} onClose={() => {}} onSaved={() => {}} />);
  });
  await settle();
}
const message = () => el('spray-assessment-message')?.textContent;

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  manager = false;
  held = {};
  posted = [];
  answer = { status: 200, body: { changed: ['efficacy'], registered: true, reregistered: true } };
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

describe('assessing a completed spraying', () => {
  it('is offered to who cannot correct it, and shows what was saved', async () => {
    await mount();
    expect(el('spray-correction-open')).toBeNull();
    await click('spray-assessment-open');
    await put('spray-assessment-efficacy', 'good');
    await click('spray-assessment-save');
    expect(posted).toEqual([{ efficacy: 'good' }]);
    expect(message()).toBe('sprayAssess.done.reregistered');
    expect(el('spraying-summary')!.textContent).toContain('sprayAssess.value.good');
  });

  it('asks for something, and sends only what changed', async () => {
    await mount();
    await click('spray-assessment-open');
    await click('spray-assessment-save');
    expect(message()).toBe('sprayAssess.nothingNew');
    await put('spray-assessment-notes', 'few left');
    await click('spray-assessment-save');
    await click('spray-assessment-open');
    await put('spray-assessment-efficacy', 'poor');
    await click('spray-assessment-save');
    expect(posted).toEqual([{ notes: 'few left' }, { efficacy: 'poor' }]);
  });

  it('saving again the same retries a record that did not follow', async () => {
    held = { efficacy: 'fair' };
    await mount();
    await click('spray-assessment-open');
    await click('spray-assessment-save');
    expect(posted).toEqual([{ efficacy: 'fair' }]);
  });

  it('a free text of before is shown, and never sent back', async () => {
    held = { efficacy: 'Muy buena' };
    await mount();
    expect(el('spraying-summary')!.textContent).toContain('Muy buena');
    await click('spray-assessment-open');
    await put('spray-assessment-notes', 'n');
    await click('spray-assessment-save');
    expect(posted).toEqual([{ notes: 'n' }]);
  });

  it('a refusal is said and keeps the form', async () => {
    answer = { status: 409, body: { detail: { code: 'record_withdrawn' } } };
    await mount();
    await click('spray-assessment-open');
    await put('spray-assessment-efficacy', 'good');
    await click('spray-assessment-save');
    expect(message()).toBe('sprayCorrection.error.record_withdrawn');
    expect(el('spray-assessment-save')).not.toBeNull();
  });
});
