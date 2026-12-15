import { describe, expect, it, vi } from 'vitest';
vi.mock('@nekazari/sdk', () => ({ i18n: null }));
import {
  KNOWN_CAUSES, causeKey, checkParams, nextPestOptions, ruleKey, stateOf, storedSprayInputs,
} from './pesticideVerdict';
import { resources } from '../i18n';

const P = 'urn:ngsi-ld:AgriParcel:acme:p1';

describe('checkParams', () => {
  it('sends what the record will carry', () => {
    const q = checkParams({ parcelId: P, productName: ' Producto A ', registryRef: 'ES-00001',
      cropId: 'urn:ngsi-ld:AgriCrop:acme:c1', date: '2026-12-05', dose: '1,5', unit: 'L/ha', target: 'Pulgón' });
    expect(Object.fromEntries(q!)).toEqual({ parcel_id: P, product_name: 'Producto A', registry_ref: 'ES-00001',
      crop_id: 'urn:ngsi-ld:AgriCrop:acme:c1', date: '2026-12-05', dose: '1.5', unit: 'L/ha', target: 'Pulgón' });
  });
  it('sends the dose with a decimal point, as the record stores it', () => {
    expect(checkParams({ parcelId: P, productName: 'A', registryRef: 'ES-1', dose: '3,5' })!.get('dose')).toBe('3.5');
  });
  it('asks nothing while the inputs are loading', () => {
    expect(checkParams({ parcelId: P, productName: 'A', registryRef: 'ES-1', ready: false })).toBeNull();
    expect(checkParams({ parcelId: P, productName: 'A', registryRef: 'ES-1', ready: true })).not.toBeNull();
  });
  it('leaves out empty optional fields', () => {
    const q = checkParams({ parcelId: P, productName: 'A', registryRef: '', dose: '', target: '  ' });
    expect([...q!.keys()]).toEqual(['parcel_id', 'product_name', 'registry_ref']);
  });
  it('asks nothing without a parcel or without a product', () => {
    expect(checkParams({ productName: 'A', registryRef: 'ES-1' })).toBeNull();
    expect(checkParams({ parcelId: P, productName: ' ', registryRef: '' })).toBeNull();
    // Control: a registry number alone is enough.
    expect(checkParams({ parcelId: P, productName: '', registryRef: 'ES-1' })).not.toBeNull();
  });
});

describe('stateOf', () => {
  it('reads a verdict', () => {
    const s = stateOf({ status: 'not_authorized', crop_eppo: 'TRZAX', causa: null,
      motivos: [{ rule: 'dosis_legal', dosis_maxima: 1 }, 'junk'], version_catalogo: '2026-12-04' });
    expect(s).toMatchObject({ status: 'not_authorized', cropEppo: 'TRZAX', catalogueVersion: '2026-12-04' });
    expect(s.motivos).toEqual([{ rule: 'dosis_legal', dosis_maxima: 1 }]);
  });
  it.each([null, {}, { status: 'pesticide_not_authorized' }, { status: 'unknown_substance' }, 'x'])(
    'anything unexpected is unverified, never red: %j', (body) => {
      expect(stateOf(body)).toMatchObject({ status: 'unverified', causa: 'catalogue_unavailable' });
    });
  it('reads the pending safety interval', () => {
    expect(stateOf({ status: 'authorized', avisos: [{ rule: 'plazo_seguridad_pendiente', plazo_dias: 21,
      cosecha_no_antes_de: '2026-12-26' }] }).interval).toEqual({ days: 21, harvestFrom: '2026-12-26' });
    expect(stateOf({ status: 'authorized', avisos: [{ rule: 'plazo_seguridad_texto' }] }).interval).toBeNull();
  });
  it('the completion falls back to the values stored on the operation', () => {
    expect(storedSprayInputs({ target: { type: 'Property', value: 'Pulgón' }, productRate: { value: 2 },
      productRateUnit: 'kg/ha' })).toEqual({ productName: '', productRegistryRef: '', productRate: '2',
      productRateUnit: 'kg/ha', target: 'Pulgón', hasOperator: '', machine: '' });
    expect(storedSprayInputs({ hasOperator: { type: 'Relationship', object: 'urn:nkz:cue:acme:aplicador:4' },
      machine: { value: { idmachine: 'R-1' } } })).toMatchObject({ hasOperator: 'urn:nkz:cue:acme:aplicador:4', machine: 'R-1' });
  });
  it('keeps the cause of an unverified verdict', () => {
    expect(stateOf({ status: 'unverified', causa: 'sin_dosis' }).causa).toBe('sin_dosis');
  });
});

describe('pest options', () => {
  const pests = (avisos: unknown) => stateOf({ status: 'unverified', causa: 'sin_plaga', avisos }).pests;
  it('reads the pests the catalogue accepts for the product and crop', () => {
    expect(pests([{ rule: 'dosis_maxima_cultivo', valores: ['2.5 l/ha'] },
      { rule: 'plagas_cultivo', valores: ['Caracoles', ' Pulgones ', '', 3] }])).toEqual(['Caracoles', 'Pulgones']);
    expect(pests([{ rule: 'dosis_maxima_cultivo', valores: ['2.5 l/ha'] }])).toEqual([]);  // control
    expect(pests('junk')).toEqual([]);
  });
  it('keeps the last list while the product and crop stay, and drops it when they change', () => {
    const first = nextPestOptions({ key: '', pests: [] }, 'ES-1|crop-a', ['Caracoles']);
    expect(first).toEqual({ key: 'ES-1|crop-a', pests: ['Caracoles'] });
    // A matched pest: the verdict no longer lists them, the field still offers them.
    expect(nextPestOptions(first, 'ES-1|crop-a', [])).toBe(first);
    expect(nextPestOptions(first, 'ES-2|crop-a', [])).toEqual({ key: 'ES-2|crop-a', pests: [] });
    expect(nextPestOptions(first, 'ES-1|crop-a', ['Mildiu'])).toEqual({ key: 'ES-1|crop-a', pests: ['Mildiu'] });
  });
});

describe('strings', () => {
  const sp = (lang: 'en' | 'es') => (resources[lang] as unknown as { spraying: Record<string, any> }).spraying;
  it.each(['en', 'es'] as const)('%s names every cause and rule the badge shows', (lang) => {
    for (const c of [...KNOWN_CAUSES, 'other']) expect(typeof sp(lang).cause[c]).toBe('string');
    for (const r of ['producto_autorizado', 'producto_autorizado_cultivo', 'dosis_legal', 'plazo_seguridad', 'other']) {
      expect(typeof sp(lang).rule[r]).toBe('string');
    }
    for (const k of ['pesticideNeedsRegistry', 'catalogueSource', 'intervalPending']) expect(typeof sp(lang)[k]).toBe('string');
  });
  it('unknown causes and rules fall back to the generic text', () => {
    expect(causeKey('sin_dosis')).toBe('spraying.cause.sin_dosis');
    expect(causeKey('nueva')).toBe('spraying.cause.other');
    expect(ruleKey('dosis_legal')).toBe('spraying.rule.dosis_legal');
    expect(ruleKey('nueva')).toBe('spraying.rule.other');
  });
});
