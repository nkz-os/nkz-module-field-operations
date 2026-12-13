import { describe, expect, it } from 'vitest';
import { seedCorrectionBody, seedCorrectionOutcome, seedCorrectionUrl, seedReadUrl, storedSeed } from './seedCorrection';
import { EMPTY_PRODUCT, EMPTY_SEED } from './treatedSeed';

const FORM = { ...EMPTY_SEED, treated: true, batch: 'L-2', quantity: '200,5',
  products: [{ productName: 'SYSTIVA', productRegistryRef: '25874' }, { productName: 'Casero', productRegistryRef: ' ' },
    { productName: ' ', productRegistryRef: '' }] };

describe('storedSeed', () => {
  it('opens on the products, lot and kilograms the sowing has now', () => {
    expect(storedSeed({ batch: 'L-1', quantity: 180, treatedSeed: [
      { name: 'SYSTIVA', registryNumber: '25874' }, { name: 'Casero', registryNumber: null }] })).toEqual({
      treated: true, batch: 'L-1', quantity: '180',
      products: [{ productName: 'SYSTIVA', productRegistryRef: '25874' }, { productName: 'Casero', productRegistryRef: '' }] });
  });
  it('a sowing without products opens untreated, with an empty row', () => {
    expect(storedSeed({ batch: null, quantity: null, treatedSeed: [] })).toEqual(
      { treated: false, batch: '', quantity: '', products: [EMPTY_PRODUCT] });
  });
  it('an answer of another shape never opens the form (a product would be lost)', () => {
    expect(storedSeed({ detail: 'x' })).toBeNull();
    expect(storedSeed(null)).toBeNull();
  });
});

describe('seedCorrectionBody', () => {
  it('sends the complete product list, the lot and the kilograms', () => {
    expect(seedCorrectionBody(FORM, ' lote mal ')).toEqual({ reason: 'lote mal', batch: 'L-2', quantity: 200.5,
      treatedSeed: [{ name: 'SYSTIVA', registryNumber: '25874' }, { name: 'Casero' }] });
  });
  it('not treated drops every product and leaves the lot and kilograms alone', () => {
    expect(seedCorrectionBody({ ...FORM, treated: false }, 'no venía tratada')).toEqual(
      { reason: 'no venía tratada', treatedSeed: [] });
  });
  it('needs a reason', () => {
    expect(seedCorrectionBody(FORM, '  ')).toBe('seedCorrection.reasonRequired');
  });
  it.each([{ batch: '' }, { quantity: '' }, { quantity: '0' }, { products: [EMPTY_PRODUCT] }])(
    'treated needs a product, the lot and kilograms above zero (%o)', (over) => {
      expect(seedCorrectionBody({ ...FORM, ...over }, 'r')).toBe('seedCorrection.incomplete');
    });
});

describe('seedCorrectionOutcome', () => {
  const keys = (o: ReturnType<typeof seedCorrectionOutcome>) => o.keys.map((k) => k.key);
  it('says what was saved and how many sprayings now name the new products', () => {
    const o = seedCorrectionOutcome(200, { changed: ['batch'], uses: [{ action: 'rebuilt', cue: 'rebuilt' }],
      sprayings: [{ cue: 'rebuilt' }, { cue: 'unchanged' }] });
    expect(o.tone).toBe('success');
    expect(o.keys).toEqual([{ key: 'seedCorrection.done.saved' },
      { key: 'seedCorrection.done.sprayings', options: { count: 1 } }]);
  });
  it('nothing changed', () => {
    expect(keys(seedCorrectionOutcome(200, { changed: [], uses: [], sprayings: [] }))).toEqual(['seedCorrection.done.nothingToDo']);
  });
  it('a repeat CUE answers «unchanged» everywhere is still nothing to do', () => {
    expect(keys(seedCorrectionOutcome(200, { changed: [], uses: [{ action: 'rebuilt', cue: 'unchanged' }],
      sprayings: [{ cue: 'unchanged' }] }))).toEqual(['seedCorrection.done.nothingToDo']);
    // Negative control: a record put back by the repeat is a change.
    expect(keys(seedCorrectionOutcome(200, { changed: [], uses: [{ action: 'restored', cue: 'restored' }],
      sprayings: [] }))).toEqual(['seedCorrection.done.saved']);
  });
  it.each([
    [{ uses: [{ cue: 'retry' }], retry: true }, 'seedCorrection.done.retry'],
    [{ uses: [{ cue: 'refused' }] }, 'seedCorrection.done.cueRefused'],
    [{ sprayings: [{ cue: 'held' }] }, 'seedCorrection.done.held'],
  ])('anything left to do is a warning (%o)', (body, key) => {
    const o = seedCorrectionOutcome(200, { changed: [], uses: [], sprayings: [], ...body });
    expect(o.tone).toBe('warning');
    expect(keys(o)).toContain(key);
  });
  it('a number not in the catalogue is said', () => {
    expect(seedCorrectionOutcome(200, { changed: ['batch'], uses: [], sprayings: [], notInCatalogue: ['ES-1'] }).keys)
      .toContainEqual({ key: 'seed.notInCatalogue', options: { numbers: 'ES-1' } });
  });
  it.each([[409, 'record_in_submission'], [502, 'cue_unavailable'], [422, 'not_a_completed_sowing']])(
    'a refusal names its cause (%s %s)', (status, code) => {
      expect(seedCorrectionOutcome(status, { detail: { code } })).toEqual(
        { tone: 'error', keys: [{ key: `seedCorrection.error.${code}` }] });
    });
  it('forbidden and unknown errors', () => {
    expect(keys(seedCorrectionOutcome(403, {}))).toEqual(['seedCorrection.error.forbidden']);
    expect(keys(seedCorrectionOutcome(500, { detail: 'boom' }))).toEqual(['seedCorrection.error.generic']);
  });
});

describe('urls', () => {
  // The base already ends in /api/field-operations (OperationDetail's API_BASE): it is never repeated.
  it('hang straight off the module base', () => {
    const base = 'https://api.example.test/api/field-operations';
    expect(seedReadUrl(base, 'urn:x:1')).toBe(`${base}/operations/urn%3Ax%3A1/treated-seed`);
    expect(seedCorrectionUrl(base, 'urn:x:1')).toBe(`${base}/operations/urn%3Ax%3A1/treated-seed-correction`);
  });
});
