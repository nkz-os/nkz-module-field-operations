import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SprayApplicationFields } from './SprayApplicationFields';
import type { SprayMasters } from '../lib/sprayMasters';

const REF = 'urn:nkz:cue:acme:aplicador:4';
const t = (k: string) => k;
const masters = (over: Partial<SprayMasters> = {}): SprayMasters => ({
  equipment: [{ idmachine: '31/100', nombre: 'Pulverizador', iteaf_vigente: false }],
  applicators: [{ ref: REF, nombre: 'Ana', numero_carne_ropo: 'NA-1', carne_vigente: true }],
  loading: false, error: false, installed: null, ...over,
});
const view = (form: Record<string, unknown>, m = masters()) => renderToStaticMarkup(
  <SprayApplicationFields idPrefix="x" form={form} onChange={() => {}} masters={m} t={t} />);

describe('SprayApplicationFields', () => {
  it('offers the CUE equipment and applicators; the applicator value is the reference', () => {
    const h = view({ machine: '31/100', hasOperator: REF });
    expect(h).toContain('list="x-equipment-options"');
    expect(h).toContain('31/100 — Pulverizador · sprayLegal.inspectionExpired');
    expect(h).toMatch(new RegExp(`<option value="${REF}" selected="">Ana \\(NA-1\\)</option>`));
    expect(h).not.toContain('sprayLegal.noApplicators');
  });

  it('keeps a stored applicator that is no longer listed', () => {
    const h = view({ hasOperator: 'urn:nkz:cue:acme:aplicador:9' }, masters({ applicators: [] }));
    expect(h).toContain('sprayLegal.applicatorUnlisted');
    expect(h).toContain('sprayLegal.noApplicators');
  });

  it('a failed master is said, not shown as an empty list', () => {
    const h = view({}, masters({ applicators: [], equipment: [], error: true }));
    expect(h).toContain('sprayLegal.mastersUnavailable');
    expect(h).not.toContain('sprayLegal.noApplicators');
  });

  it('with CUE: marks the applicator, says the equipment is missing, and reads an empty list again', () => {
    const on = { installed: true, reload: () => {} };
    const h = renderToStaticMarkup(<SprayApplicationFields idPrefix="x" form={{}} onChange={() => {}} t={t}
      masters={masters({ ...on, applicators: [] })} missing={['hasOperator']} />);
    expect(h).toContain('sprayLegal.applicator *');
    expect(h).toContain('sprayLegal.equipmentMissing');
    expect(h).toContain('sprayLegal.reloadMasters');
    expect(view({ machine: '31/100' }, masters(on))).not.toMatch(/equipmentMissing|reloadMasters| \*/);
    expect(view({}, masters({ ...on, installed: false, applicators: [] }))).not.toMatch(/equipmentMissing|reloadMasters/);
  });
});
