import { describe, expect, it, vi } from 'vitest';
vi.mock('@nekazari/sdk', () => ({ i18n: null }));
import { KNOWN_CAUSES, causeKey, checkParams, ruleKey, stateOf } from './pesticideVerdict';
import { resources } from '../i18n';

const P = 'urn:ngsi-ld:AgriParcel:acme:p1';

describe('checkParams', () => {
  it('sends what the record will carry', () => {
    const q = checkParams({ parcelId: P, productName: ' Producto A ', registryRef: 'ES-00001',
      cropId: 'urn:ngsi-ld:AgriCrop:acme:c1', date: '2026-12-05', dose: '1,5', unit: 'L/ha', target: 'Pulgón' });
    expect(Object.fromEntries(q!)).toEqual({ parcel_id: P, product_name: 'Producto A', registry_ref: 'ES-00001',
      crop_id: 'urn:ngsi-ld:AgriCrop:acme:c1', date: '2026-12-05', dose: '1,5', unit: 'L/ha', target: 'Pulgón' });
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
  it('keeps the cause of an unverified verdict', () => {
    expect(stateOf({ status: 'unverified', causa: 'sin_dosis' }).causa).toBe('sin_dosis');
  });
});

describe('strings', () => {
  const sp = (lang: 'en' | 'es') => (resources[lang] as unknown as { spraying: Record<string, any> }).spraying;
  it.each(['en', 'es'] as const)('%s names every cause and rule the badge shows', (lang) => {
    for (const c of [...KNOWN_CAUSES, 'other']) expect(typeof sp(lang).cause[c]).toBe('string');
    for (const r of ['producto_autorizado', 'producto_autorizado_cultivo', 'dosis_legal', 'plazo_seguridad', 'other']) {
      expect(typeof sp(lang).rule[r]).toBe('string');
    }
    for (const k of ['pesticideNeedsRegistry', 'catalogueSource']) expect(typeof sp(lang)[k]).toBe('string');
  });
  it('unknown causes and rules fall back to the generic text', () => {
    expect(causeKey('sin_dosis')).toBe('spraying.cause.sin_dosis');
    expect(causeKey('nueva')).toBe('spraying.cause.other');
    expect(ruleKey('dosis_legal')).toBe('spraying.rule.dosis_legal');
    expect(ruleKey('nueva')).toBe('spraying.rule.other');
  });
});
