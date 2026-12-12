import { describe, expect, it } from 'vitest';
import { EMPTY_SEED, seedBody, seedErrorKey, seedOutcome, seedReady } from './treatedSeed';

const treated = (over = {}) => ({ ...EMPTY_SEED, treated: true,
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
    expect(seedBody(treated({ products: [{ productName: '', productRegistryRef: '' }, { productName: 'A', productRegistryRef: '' }] })))
      .toEqual({ treatedSeed: [{ name: 'A' }] });
  });
  it('needs a named product and kg empty or above zero', () => {
    expect(seedReady(treated())).toBe(true);
    expect(seedReady(treated({ products: [{ productName: ' ', productRegistryRef: 'ES-1' }] }))).toBe(false);
    for (const quantity of ['0', '-2', 'abc']) expect(seedReady(treated({ quantity }))).toBe(false);
  });
});

describe('treated seed answer', () => {
  const sent = { treatedSeed: [{ name: 'A' }] };
  it('an answer without treatedSeed to a request that had it is never a silent success', () => {
    expect(seedOutcome(sent, { operation_id: 'x' })).toEqual({ missing: true, pending: 0 });
    expect(seedOutcome(sent, null)).toEqual({ missing: true, pending: 0 });
  });
  it('counts the uses CUE did not confirm; a request without treated seed expects nothing', () => {
    expect(seedOutcome(sent, { treatedSeed: [
      { operation_id: 'u1', registration: { status: 'registered' } },
      { operation_id: 'u2', registration: { status: 'not_confirmed' } },
      { operation_id: 'u3' }] })).toEqual({ missing: false, pending: 1 });
    expect(seedOutcome({}, {})).toEqual({ missing: false, pending: 0 });
  });
  it('maps its error codes and only them', () => {
    expect(seedErrorKey('registry_number_unknown')).toBe('seed.error.registry_number_unknown');
    expect(seedErrorKey('treated_seed_not_saved')).toBe('seed.error.treated_seed_not_saved');
    expect(seedErrorKey('no_planned_crop')).toBeNull();
    expect(seedErrorKey(undefined)).toBeNull();
  });
});
