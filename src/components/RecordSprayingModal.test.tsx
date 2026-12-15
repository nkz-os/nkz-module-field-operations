import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@nekazari/sdk', () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k),
    i18n: { language: 'es' } }),
  useAuth: () => ({ hasAnyRole: () => false }),
}));

import { SprayRecordView, type SprayRecordViewProps } from './RecordSprayingModal';
import { EMPTY_SPRAY_FORM } from '../lib/recordSpraying';
import type { StandingCropsState } from '../hooks/useStandingCrops';

const WHEAT = { crop_id: 'urn:ngsi-ld:AgriCrop:acme:c1', species: 'TRZAX', role: 'main_crop', name: 'Trigo' };
const standing: StandingCropsState = { data: { date: '2026-12-04', timeZone: 'Europe/Madrid', crops: [WHEAT] },
  loading: false, error: false };
const form = { ...EMPTY_SPRAY_FORM, parcelId: 'urn:ngsi-ld:AgriParcel:acme:p1', date: '2026-12-04' };

const view = (over: Partial<SprayRecordViewProps> = {}) => renderToStaticMarkup(
  <SprayRecordView loading={false} loadError={false} parcels={[{ id: 'urn:ngsi-ld:AgriParcel:acme:p1', name: 'Soto Alto' }]}
    form={form} today="2026-12-04" standing={standing} validation={{ status: 'idle', detail: '' }} saving={false}
    error={null} onChange={() => {}} onSubmit={() => {}} onClose={() => {}} onRetry={() => {}} {...over} />);

describe('SprayRecordView', () => {
  it('parcel, date capped at today, product, dose with unit, and the register fields', () => {
    const h = view();
    expect(h).toContain('recordSpray.title');
    expect(h).toContain('Soto Alto');
    expect(h).toContain('max="2026-12-04"');
    expect(h).toContain('id="spray-record-product"');
    expect(h).toContain('id="spray-record-registry"');
    expect(h).toContain('id="spray-record-unit"');
    expect(h).toContain('kg/ha');
    expect(h).toContain('id="spray-crop-single"');
    expect(h).toContain('id="spray-treated-area"');
    expect(h).toContain('id="spray-start-time"');
    expect(h).toContain('id="spray-bbch"');
  });
  it('offers the CUE equipment and applicators', () => {
    const h = view({ masters: { equipment: [{ idmachine: '31/100', nombre: '', iteaf_vigente: true }],
      applicators: [{ ref: 'urn:nkz:cue:acme:aplicador:4', nombre: 'Ana', numero_carne_ropo: 'NA-1', carne_vigente: true }],
      loading: false, error: false, installed: true } });
    expect(h).toContain('recordSpray.targetRequired *');
    expect(view()).toContain('recordSpray.target<');  // without CUE it says it is optional
    expect(h).toContain('sprayLegal.missingWithCue');
    expect(h).toContain('id="spray-record-equipment"');
    expect(h).toContain('id="spray-record-applicator"');
    expect(h).toContain('Ana (NA-1)');
  });
  it('shows the register fields only once a parcel and a day are chosen', () => {
    const h = view({ form: { ...EMPTY_SPRAY_FORM, date: '2026-12-04' } });
    expect(h).not.toContain('id="spray-treated-area"');
    expect(h).not.toContain('sprayLegal.missing');
  });
  it('marks the missing register fields and keeps submit disabled', () => {
    const h = view();
    expect(h).toContain('recordSpray.productRegistryRef *');
    expect(h).toContain('sprayLegal.missing');
    expect(h).toMatch(/id="spray-record-submit"[^>]*\sdisabled=""/);
  });
  it('enables submit when everything required is there', () => {
    const full = { ...form, productName: 'Producto A', productRate: '1.5', productRateUnit: 'g/ha', productRegistryRef: 'ES-00001', treatedAreaHa: '2' };
    expect(view({ form: full })).not.toMatch(/id="spray-record-submit"[^>]*\sdisabled=""/);
    expect(view({ form: full, standing: { data: null, loading: true, error: false } }))
      .toMatch(/id="spray-record-submit"[^>]*\sdisabled=""/);
  });
  it('preselects no dose unit and needs one before saving', () => {
    const select = (h: string) => /<select id="spray-record-unit".*?<\/select>/.exec(h)?.[0] ?? '';
    const full = { ...form, productName: 'Producto A', productRate: '1.5', productRegistryRef: 'ES-00001', treatedAreaHa: '2' };
    const h = view({ form: full });
    expect(select(h)).toContain('<option value="" selected="">');
    expect(h).toContain('recordSpray.productRateUnit *');
    expect(h).toMatch(/id="spray-record-submit"[^>]*\sdisabled=""/);
    expect(select(view({ form: { ...full, productRateUnit: 'kg/ha' } }))).not.toContain('value=""');
  });
  it('load error offers a retry; no parcels says so; a refusal is shown', () => {
    expect(view({ loadError: true })).toContain('record.loadError');
    expect(view({ parcels: [] })).toContain('recordSpray.noParcels');
    const h = view({ error: 'La unidad de la dosis no es válida.' });
    expect(h).toContain('role="alert"');
    expect(h).toContain('La unidad de la dosis no es válida.');
  });
});
