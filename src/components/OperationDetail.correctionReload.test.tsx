// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@nekazari/sdk', () => {
  const t = (k: string) => k;
  return { useTranslation: () => ({ t }), useAuth: () => ({ hasAnyRole: () => true }) };
});

import OperationDetail from './OperationDetail';
import { normalizeOperation } from '../lib/normalizeOperation';

const ID = 'urn:ngsi-ld:AgriParcelOperation:acme:o1';
const LUIS = 'urn:nkz:cue:acme:aplicador:1';
const ANA = 'urn:nkz:cue:acme:aplicador:2';
const PEDRO = 'urn:nkz:cue:acme:aplicador:3';

/** What the broker holds. */
let held: { machine: string; hasOperator: string };
let posted: Record<string, unknown>[];
let answer: Record<string, unknown>;
let readFails: boolean;
let root: Root;
let host: HTMLDivElement;

const entity = () => ({
  id: ID, type: 'AgriParcelOperation',
  operationType: { type: 'Property', value: 'spraying' }, status: { type: 'Property', value: 'completed' },
  workOrder: { type: 'Property', value: 'REG-2026-12-04' },
  machine: { type: 'Property', value: { idmachine: held.machine } },
  hasOperator: { type: 'Relationship', object: held.hasOperator },
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  if (url.endsWith('/spray-correction')) {
    const body = JSON.parse(String(init?.body));
    posted.push(body);
    if (body.machine) held.machine = body.machine;
    if (body.hasOperator) held.hasOperator = body.hasOperator;
    return json(answer);
  }
  if (url.endsWith(`/operations/${encodeURIComponent(ID)}`)) return readFails ? json({}, 503) : json(entity());
  if (url.endsWith('/aplicadores-ropo')) return json([LUIS, ANA, PEDRO].map((ref, i) => ({ ref, nombre: ['Luis', 'Ana', 'Pedro'][i] })));
  if (url.endsWith('/equipos-roma')) return json([]);
  return json({}, 404);
}

const el = <T extends HTMLElement>(id: string) => host.querySelector<T>(`#${id}`);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
async function click(id: string) {
  await act(async () => { el(id)!.click(); });
  await settle();
}
/** Type or choose, as React sees it. */
async function put(id: string, value: string) {
  const field = el<HTMLInputElement | HTMLSelectElement>(id)!;
  const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}
const value = (id: string) => el<HTMLInputElement>(id)?.value;
const message = () => el('spray-correction-message');

beforeEach(async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  held = { machine: 'ROMA-1', hasOperator: LUIS };
  posted = [];
  answer = { changed: ['machine'], registered: true, reregistered: true };
  readFails = false;
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => {
    root.render(<OperationDetail parcel="North field" operation={normalizeOperation(entity())} onClose={() => {}} onSaved={() => {}} />);
  });
  await settle();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function correct(machine: string, operator: string) {
  await click('spray-correction-open');
  await put('spray-correction-equipment', machine);
  await put('spray-correction-applicator', operator);
  await put('spray-correction-reason', 'wrong person');
  await click('spray-correction-save');
}

describe('OperationDetail: a saved correction stays saved', () => {
  it('shows the corrected values', async () => {
    await correct('ROMA-2', ANA);
    const summary = el('spraying-summary')!.textContent!;
    expect(summary).toContain('ROMA-2');
    expect(summary).toContain('Ana');
    expect(summary).not.toContain('ROMA-1');
  });

  it('saving again to retry the CUE record sends the corrected values, not the first ones', async () => {
    answer = { changed: ['hasOperator', 'machine'], registered: true, reregistered: false, retry: true };
    await correct('ROMA-2', ANA);
    await click('spray-correction-open');
    const opened = [value('spray-correction-equipment'), value('spray-correction-applicator')];
    await put('spray-correction-reason', 'retry');
    await click('spray-correction-save');
    expect(posted[1]).toEqual({ reason: 'retry' });
    expect(opened).toEqual(['ROMA-2', ANA]);
    expect(held).toEqual({ machine: 'ROMA-2', hasOperator: ANA });
  });

  it('sends only the field touched, and warns that the confirmed enclosures stay', async () => {
    await click('spray-correction-open');
    expect(el('spray-correction-enclosures')).toBeNull();
    await put('spray-correction-area', '2,5');
    expect(el('spray-correction-enclosures')!.textContent).toBe('sprayCorrection.enclosuresStay');
    await put('spray-correction-reason', 'typo');
    await click('spray-correction-save');
    expect(posted).toEqual([{ treatedAreaHa: '2,5', reason: 'typo' }]);
  });

  it('opens on what the broker holds when somebody else corrected it meanwhile', async () => {
    held = { machine: 'ROMA-9', hasOperator: LUIS };
    await click('spray-correction-open');
    await put('spray-correction-applicator', ANA);
    await put('spray-correction-reason', 'wrong person');
    await click('spray-correction-save');
    expect(held).toEqual({ machine: 'ROMA-9', hasOperator: ANA });
  });

  it('sends only what the user changed: a correction made while the form is open is kept', async () => {
    await click('spray-correction-open');
    held = { machine: 'ROMA-9', hasOperator: LUIS };
    await put('spray-correction-applicator', ANA);
    await put('spray-correction-reason', 'wrong person');
    await click('spray-correction-save');
    expect(posted[0]).toEqual({ hasOperator: ANA, reason: 'wrong person' });
    expect(held).toEqual({ machine: 'ROMA-9', hasOperator: ANA });
  });

  it('does not open on old values when the operation cannot be read', async () => {
    readFails = true;
    await click('spray-correction-open');
    expect(el('spray-correction-save')).toBeNull();
    expect(message()!.textContent).toBe('sprayCorrection.error.notLoaded');
    expect(message()!.className).toContain('danger');
  });

  it('says so when it was saved but the operation could not be read again', async () => {
    await click('spray-correction-open');
    readFails = true;
    await put('spray-correction-equipment', 'ROMA-2');
    await put('spray-correction-reason', 'wrong machine');
    await click('spray-correction-save');
    expect(message()!.textContent).toBe('sprayCorrection.done.reregistered sprayCorrection.done.notReloaded');
    expect(message()!.className).toContain('warning');
  });

  it('a record CUE did not rebuild is a warning, not a success', async () => {
    answer = { changed: ['machine'], registered: true, reregistered: false, retry: true };
    await correct('ROMA-2', ANA);
    expect(message()!.className).toContain('warning');
  });
});
