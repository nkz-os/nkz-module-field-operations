import { describe, expect, it } from 'vitest';
import {
  EMPTY_SEED, seedBody, seedErrorKey, seedNotices, seedOutcome, seedProducts, seedReady, seedSowingAttrs,
} from './treatedSeed';

const treated = (over = {}) => ({ ...EMPTY_SEED, treated: true, batch: 'L-7', quantity: '180',
  products: [{ productName: ' HILEO NT ', productRegistryRef: ' ES-00599 ' }, { productName: 'Casera', productRegistryRef: '' }],
  ...over });

describe('treated seed body', () => {
  it('is empty when the seed is not treated, whatever was typed', () => {
    expect(seedBody({ ...treated(), treated: false })).toEqual({});
    expect(seedReady(EMPTY_SEED)).toBe(true);
  });
  it('sends each named product, the number only when typed, lot and kg', () => {
    expect(seedBody(treated({ batch: ' L-7 ', quantity: '180,5' }))).toEqual({
      treatedSeed: [{ name: 'HILEO NT', registryNumber: 'ES-00599' }, { name: 'Casera' }],
      batch: 'L-7', quantity: 180.5,
    });
  });
  it('splits into lot and kg (completion) and products (added after)', () => {
    expect(seedSowingAttrs(treated())).toEqual({ batch: 'L-7', quantity: 180 });
    expect(seedProducts(treated())).toEqual({ treatedSeed: [{ name: 'HILEO NT', registryNumber: 'ES-00599' }, { name: 'Casera' }] });
    expect(seedProducts(EMPTY_SEED)).toEqual({});
  });
  it('needs a named product, the lot and kg above zero', () => {
    expect(seedReady(treated())).toBe(true);
    expect(seedReady(treated({ products: [{ productName: ' ', productRegistryRef: 'ES-1' }] }))).toBe(false);
    expect(seedReady(treated({ batch: ' ' }))).toBe(false);
    for (const quantity of ['', '0', '-2', 'abc']) expect(seedReady(treated({ quantity }))).toBe(false);
  });
});

describe('treated seed answer', () => {
  const sent = { treatedSeed: [{ name: 'A' }] };
  it('an answer without treatedSeed to a request that had it is never a silent success', () => {
    expect(seedOutcome(sent, { operation_id: 'x' }).missing).toBe(true);
    expect(seedOutcome(sent, null).missing).toBe(true);
    expect(seedOutcome(sent, { treatedSeed: [] }).missing).toBe(true);
  });
  it('counts unconfirmed uses and lists numbers kept with a notice', () => {
    const o = seedOutcome(sent, { treatedSeed: { uses: [
      { operation_id: 'u1', registration: { status: 'registered' } },
      { operation_id: 'u2', registration: { status: 'not_confirmed' } },
      { operation_id: 'u3' }], notInCatalogue: ['ES-9'] } });
    expect(o).toEqual({ missing: false, pending: 1, notInCatalogue: ['ES-9'] });
    expect(seedNotices(o).map((n) => n.key)).toEqual(['seed.notInCatalogue', 'seed.pendingRegistration']);
    expect(seedOutcome({}, {})).toEqual({ missing: false, pending: 0, notInCatalogue: [] });
  });
  it('maps its error codes and only them', () => {
    expect(seedErrorKey('treated_seed_not_saved')).toBe('seed.error.treated_seed_not_saved');
    expect(seedErrorKey('registry_number_unknown')).toBeNull();
    expect(seedErrorKey('no_planned_crop')).toBeNull();
  });
});
