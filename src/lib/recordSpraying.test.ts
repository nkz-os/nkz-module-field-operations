import { describe, expect, it } from 'vitest';
import {
  EMPTY_SPRAY_FORM, buildSprayRecordBody, canRecordSpraying, isRecorded, sprayParcels, sprayRecordErrorKey,
  sprayRecordMissing, type SprayRecordForm,
} from './recordSpraying';
import type { StandingCrops } from './sprayingForm';

const ID = '3f0c1f7e-8d2a-4c55-9b1e-2a6f4d8e9c01';
const WHEAT = { crop_id: 'urn:ngsi-ld:AgriCrop:acme:c1', species: 'TRZAX', role: 'main_crop', name: 'Trigo' };
const zone = (crops = [WHEAT], timeZone: string | null = 'Europe/Madrid'): StandingCrops =>
  ({ date: '2026-12-04', timeZone, crops });
const filled = (over: Partial<SprayRecordForm> = {}): SprayRecordForm => ({
  ...EMPTY_SPRAY_FORM, parcelId: 'urn:ngsi-ld:AgriParcel:acme:p1', date: '2026-12-04', productName: ' Producto A ',
  productRate: '1,5', productRateUnit: 'L/ha', productRegistryRef: ' ES-00001 ', treatedAreaHa: '2.5', ...over,
});

describe('sprayParcels', () => {
  it('lists readable parcels only, by name or id', () => {
    const out = sprayParcels([
      { id: 'p1', name: 'Soto', area: 1, readable: true, cycles: [] },
      { id: 'p2', name: null, area: 1, readable: true, cycles: [] },
      { id: 'p3', name: 'Hidden', area: 1, readable: false, cycles: [] },
    ]);
    expect(out).toEqual([{ id: 'p1', name: 'Soto' }, { id: 'p2', name: 'p2' }]);
  });
});

describe('canRecordSpraying', () => {
  const ready = { data: zone(), loading: false };
  it('needs parcel, date, product, a positive dose and the register fields', () => {
    expect(canRecordSpraying(filled(), ready)).toBe(true);  // single standing crop is taken
    expect(canRecordSpraying(filled({ parcelId: '' }), ready)).toBe(false);
    expect(canRecordSpraying(filled({ date: '' }), ready)).toBe(false);
    expect(canRecordSpraying(filled({ productName: '  ' }), ready)).toBe(false);
    expect(canRecordSpraying(filled({ productRate: '0' }), ready)).toBe(false);
    expect(canRecordSpraying(filled({ productRate: 'abc' }), ready)).toBe(false);
    expect(canRecordSpraying(filled({ productRegistryRef: '' }), ready)).toBe(false);
    expect(canRecordSpraying(filled({ treatedAreaHa: '' }), ready)).toBe(false);
    expect(canRecordSpraying(filled({ productRateUnit: '' }), ready)).toBe(false);
  });
  it('starts with no dose unit, so the one sent is the one chosen', () => {
    expect(EMPTY_SPRAY_FORM.productRateUnit).toBe('');
    expect(sprayRecordMissing(filled({ productRateUnit: '' }), zone())).toEqual(['productRateUnit']);
    const r = buildSprayRecordBody(filled({ productRateUnit: '' }), zone(), ID);
    expect(r.ok && Object.keys(r.body)).not.toContain('productRateUnit');
  });
  it('waits for the crops of the day, and asks for one when several stand', () => {
    expect(canRecordSpraying(filled(), { data: null, loading: true })).toBe(false);
    const two = zone([WHEAT, { ...WHEAT, crop_id: 'urn:ngsi-ld:AgriCrop:acme:c2' }]);
    expect(canRecordSpraying(filled(), { data: two, loading: false })).toBe(false);
    expect(canRecordSpraying(filled({ crop_id: 'urn:ngsi-ld:AgriCrop:acme:c2' }), { data: two, loading: false })).toBe(true);
  });
  it('lets an unreadable crop list through (the backend decides)', () => {
    expect(canRecordSpraying(filled(), { data: null, loading: false })).toBe(true);
    expect(sprayRecordMissing(filled(), null)).toEqual([]);
  });
});

describe('buildSprayRecordBody', () => {
  it('sends the equipment and the applicator reference, trimmed', () => {
    const r = buildSprayRecordBody(filled({ machine: ' 31/100 ', hasOperator: 'urn:nkz:cue:acme:aplicador:4' }), zone(), ID);
    expect(r.ok && r.body.machine).toBe('31/100');
    expect(r.ok && r.body.hasOperator).toBe('urn:nkz:cue:acme:aplicador:4');
  });
  it('builds the record body: trimmed text, numbers as numbers, the standing crop, no empty field', () => {
    const r = buildSprayRecordBody(filled({ phenologicalStage: '7', startTime: '09:30' }), zone(), ID);
    expect(r).toEqual({ ok: true, body: {
      operation_type: 'spraying', parcel_id: 'urn:ngsi-ld:AgriParcel:acme:p1', date: '2026-12-04', client_id: ID,
      productName: 'Producto A', productRate: 1.5, productRateUnit: 'L/ha', productRegistryRef: 'ES-00001',
      treatedAreaHa: 2.5, phenologicalStage: '07', startTime: '09:30', crop_id: WHEAT.crop_id,
    } });
  });
  it('sends the chosen unit and the target, leaves out what is empty', () => {
    const r = buildSprayRecordBody(filled({ productRateUnit: 'kg/ha', target: ' Oidio ', productRegistryRef: ' ' }), zone([]), ID);
    expect(r.ok && r.body).toMatchObject({ productRateUnit: 'kg/ha', target: 'Oidio' });
    expect(r.ok && Object.keys(r.body)).not.toContain('productRegistryRef');
    expect(r.ok && Object.keys(r.body)).not.toContain('crop_id');
    expect(r.ok && Object.keys(r.body)).not.toContain('startTime');
    expect(r.ok && Object.keys(r.body)).not.toContain('phenologicalStage');
  });
  it('refuses a bad BBCH stage, and a start time without a parcel zone', () => {
    expect(buildSprayRecordBody(filled({ phenologicalStage: '120' }), zone(), ID))
      .toEqual({ ok: false, errorKey: 'sprayLegal.error.invalid_phenological_stage' });
    expect(buildSprayRecordBody(filled({ startTime: '09:30' }), zone([WHEAT], null), ID))
      .toEqual({ ok: false, errorKey: 'sprayLegal.error.parcel_timezone_missing' });
  });
  it('never sends a crop chosen for another day', () => {
    const r = buildSprayRecordBody(filled({ crop_id: 'urn:ngsi-ld:AgriCrop:acme:old' }), zone([]), ID);
    expect(r.ok && Object.keys(r.body)).not.toContain('crop_id');
  });
});

describe('answers', () => {
  it('201 and the 200 of a retry are recorded; anything else is not', () => {
    expect(isRecorded(201)).toBe(true);
    expect(isRecorded(200)).toBe(true);
    expect(isRecorded(409)).toBe(false);
    expect(isRecorded(503)).toBe(false);
  });
  it('maps refusals: spraying codes, record codes, then generic', () => {
    expect(sprayRecordErrorKey('invalid_unit')).toBe('recordSpray.error.invalid_unit');
    expect(sprayRecordErrorKey('crop_not_standing')).toBe('sprayLegal.error.crop_not_standing');
    expect(sprayRecordErrorKey('future_date')).toBe('record.error.future_date');
    expect(sprayRecordErrorKey('something_else')).toBe('record.error.generic');
    expect(sprayRecordErrorKey(undefined)).toBe('record.error.generic');
  });
});

describe('efficacy and remarks of a record', () => {
  it('are sent when given', () => {
    const r = buildSprayRecordBody({ ...EMPTY_SPRAY_FORM, productRate: '1', efficacy: 'poor', notes: ' n ' }, null, 'c1');
    expect(r.ok && r.body).toMatchObject({ efficacy: 'poor', notes: 'n' });
    const none = buildSprayRecordBody({ ...EMPTY_SPRAY_FORM, productRate: '1' }, null, 'c1');
    expect(none.ok && ('efficacy' in none.body || 'notes' in none.body)).toBe(false);
  });
});

describe('canRecordSpraying with the CUE masters', () => {
  const ready = { data: zone(), loading: false };
  const masters = { equipment: [], applicators: [], loading: false, error: false, installed: true };
  const given = { target: 'Oidio', hasOperator: 'urn:nkz:cue:acme:aplicador:4' };
  it('waits for them, then asks for pest and applicator only where CUE is installed', () => {
    expect(canRecordSpraying(filled(given), ready, { ...masters, loading: true })).toBe(false);
    expect(canRecordSpraying(filled(given), ready, masters)).toBe(true);
    expect(canRecordSpraying(filled({ ...given, target: '' }), ready, masters)).toBe(false);
    expect(canRecordSpraying(filled({ ...given, hasOperator: '' }), ready, masters)).toBe(false);
    const bare = filled({ target: '', hasOperator: '' });
    expect(canRecordSpraying(bare, ready, { ...masters, installed: false })).toBe(true);
    expect(canRecordSpraying(bare, ready, { ...masters, installed: null })).toBe(true);
    expect(canRecordSpraying(filled({ ...given, hasOperator: '' }), ready, { ...masters, error: true })).toBe(true);
  });
});
