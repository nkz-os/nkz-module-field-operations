import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@nekazari/sdk', () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k),
    i18n: { language: 'es' } }),
}));

import { RecordFormView, localToday, type RecordFormViewProps } from './RecordOperationModal';
import type { RecordTarget } from '../lib/recordModel';

const target: RecordTarget = { parcelId: 'urn:ngsi-ld:AgriParcel:b', parcelName: 'Soto Alto', cropId: 'c1',
  species: 'TRZAX', role: 'main_crop', variety: 'KWS KEITUM', campaign: 2027, plannedStart: '2026-11-01', name: null, harvestCampaign: null };

const view = (over: Partial<RecordFormViewProps>) => renderToStaticMarkup(
  <RecordFormView kind="sowing" loading={false} loadError={false} targets={[target]} names={{ TRZAX: 'trigo' }}
    form={{ parcelId: '', cropId: '', date: '2026-11-20', variety: '', seedingRate: '', sowingMethod: '', harvestedWeight: '' }}
    today="2026-11-20" saving={false} error={null} onChange={() => {}} onSubmit={() => {}} onClose={() => {}}
    onRetry={() => {}} {...over} />);

describe('RecordFormView', () => {
  it('sowing: treated seed asks products, number, lot and kg only when ticked', () => {
    const seed = { treated: false, products: [{ productName: '', productRegistryRef: '' }], batch: '', quantity: '' };
    const off = view({ seed, onSeedChange: () => {} });
    expect(off).toContain('seed.treated');
    expect(off).not.toContain('seed.batch');
    const on = view({ seed: { ...seed, treated: true, products: [{ productName: 'Casera', productRegistryRef: '' }] },
      onSeedChange: () => {} });
    for (const k of ['seed.product', 'seed.registryNumber', 'seed.batch', 'seed.quantity', 'seed.freeTextNotice']) {
      expect(on).toContain(k);
    }
    expect(view({ kind: 'harvesting', seed, onSeedChange: () => {} })).not.toContain('seed.treated');
  });
  it('sowing: a ticked treated seed without a product keeps submit disabled', () => {
    const form = { parcelId: 'p', cropId: 'c1', date: '2026-11-20', variety: '', seedingRate: '180',
      sowingMethod: '', harvestedWeight: '' };
    const seed = { treated: true, products: [{ productName: '', productRegistryRef: '' }], batch: '', quantity: '' };
    expect(view({ form, seed, onSeedChange: () => {} })).toMatch(/id="record-submit"[^>]*\sdisabled=""/);
    const named = { ...seed, batch: 'L-7', quantity: '90', products: [{ productName: 'A', productRegistryRef: '' }] };
    expect(view({ form, seed: { ...named, batch: '' }, onSeedChange: () => {} })).toMatch(/id="record-submit"[^>]*\sdisabled=""/);
    expect(view({ form, seed: named, onSeedChange: () => {} })).not.toMatch(/id="record-submit"[^>]*\sdisabled=""/);
  });
  it('sowing: crop list with the crop name, date capped at today, sowing fields', () => {
    const h = view({});
    expect(h).toContain('record.titleSowing');
    expect(h).toContain('Soto Alto — trigo');
    expect(h).toContain('max="2026-11-20"');
    expect(h).toContain('record.seedingRate');
    expect(h).not.toContain('record.harvestedWeight');
  });
  it('harvest: only the weight', () => {
    const h = view({ kind: 'harvesting' });
    expect(h).toContain('record.titleHarvest');
    expect(h).toContain('record.harvestedWeight');
    expect(h).not.toContain('record.seedingRate');
  });
  it('offers uprooting only for perennial targets', () => {
    const h = view({ kind: 'uprooting', targets: [{ ...target, species: 'OLVEU', name: null }] });
    expect(h).toContain('record.titleUprooting');
    expect(h).not.toContain('record.harvestedWeight');
    expect(h).not.toContain('record.seedingRate');
    expect(view({ kind: 'uprooting', targets: [] })).toContain('record.noTargetsUprooting');
  });
  it('shows harvest campaign label', () => {
    const h = view({ kind: 'harvesting', targets: [{ ...target, harvestCampaign: '2026/27' }] });
    expect(h).toContain('record.harvestCampaign:{&quot;campaign&quot;:&quot;2026/27&quot;}');
  });
  it('no crop to sow says where to plan it', () => {
    expect(view({ targets: [] })).toContain('record.noTargetsSowing');
  });
  it('shows the server reason and keeps the form', () => {
    const h = view({ error: 'No hay ningún cultivo planificado' });
    expect(h).toContain('role="alert"');
    expect(h).toContain('No hay ningún cultivo planificado');
  });
  it('submit stays disabled until a crop is chosen', () => {
    expect(view({})).toMatch(/id="record-submit"[^>]*\sdisabled=""/);
    expect(view({ form: { parcelId: 'p', cropId: 'c1', date: '2026-11-20', variety: '', seedingRate: '180',
      sowingMethod: '', harvestedWeight: '' } })).not.toMatch(/id="record-submit"[^>]*\sdisabled=""/);
  });
  it('sowing: the variety field suggests the catalog and flags an unknown variety', () => {
    const entries = [{ name: 'FILON', key: 'FILON', cerealType: 'winter' as const }];
    const form = { parcelId: 'p', cropId: 'c1', date: '2026-11-20', variety: 'Nueva X', seedingRate: '', sowingMethod: '', harvestedWeight: '' };
    const h = view({ varietyEntries: entries, form });
    expect(h).toContain('<datalist id="record-variety-list"><option value="FILON"></option></datalist>');
    expect(h).toContain('record.varietyNotInCatalog');
    expect(view({ form })).not.toContain('record.varietyNotInCatalog');
  });
  it('load error offers a retry', () => {
    expect(view({ loadError: true })).toContain('record.loadError');
  });
});

describe('localToday', () => {
  it('is the local calendar day', () => {
    expect(localToday(new Date(2026, 10, 20, 23, 30))).toBe('2026-11-20');
  });
});
