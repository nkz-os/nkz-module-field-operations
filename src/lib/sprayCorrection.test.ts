import { describe, expect, it } from 'vitest';
import {
  EMPTY_CORRECTION, correctionBody, correctionOutcome, enclosuresMayNotFit, sprayCorrectionUrl, storedCorrection,
} from './sprayCorrection';

const REF = 'urn:nkz:cue:acme:aplicador:4';

describe('sprayCorrectionUrl', () => {
  it('is served under the cue bridge, next to registrar-siex', () => {
    expect(sprayCorrectionUrl('https://api.example/api/field-operations', 'urn:ngsi-ld:AgriParcelOperation:acme:o1'))
      .toBe('https://api.example/api/field-operations/cue/operations/urn%3Angsi-ld%3AAgriParcelOperation%3Aacme%3Ao1/spray-correction');
  });
});

describe('storedCorrection', () => {
  const op = {
    machine: { type: 'Property', value: [{ idmachine: 'ROMA-1' }] }, hasOperator: { type: 'Relationship', object: REF },
    productName: { type: 'Property', value: 'A' }, productRate: { type: 'Property', value: 1.5 },
    'https://nkz-os.org/ns/treatedAreaHa': { type: 'Property', value: 2 }, timeSource: { type: 'Property', value: 'user' },
    startedAt: { type: 'Property', value: { '@value': '2026-06-30T22:30:00Z' } },
    endedAt: { type: 'Property', value: { '@value': '2026-06-30T22:30:00Z' } },
    refAgriCrop: { type: 'Relationship', object: 'urn:crop' },
  };
  it('reads the operation as the broker answers it, in the parcel time zone', () => {
    expect(storedCorrection(op, 'Europe/Madrid')).toEqual({
      ...EMPTY_CORRECTION, machine: 'ROMA-1', hasOperator: REF, productName: 'A', productRate: '1.5', treatedAreaHa: '2',
      date: '2026-07-01', startTime: '00:30', crop_id: 'urn:crop' });
  });
  it('without a zone gives no start time, never one of the browser', () => {
    expect(storedCorrection(op)).toMatchObject({ startTime: '', date: '2026-06-30' });
    expect(storedCorrection({})).toEqual(EMPTY_CORRECTION);
  });
  it('a default stamp is not a start time', () => {
    expect(storedCorrection({ ...op, timeSource: undefined }, 'Europe/Madrid')).toMatchObject({ startTime: '', date: '2026-06-30' });
  });
});

describe('correctionBody', () => {
  const stored = { ...EMPTY_CORRECTION, productName: 'A', productRegistryRef: 'ES-1', productRate: '2', productRateUnit: 'L/ha', machine: 'ROMA-1' };
  it('sends only what changed, trimmed, with the reason', () => {
    expect(correctionBody({ ...stored, machine: ' ROMA-2 ', treatedAreaHa: '3' }, ' typo ', stored))
      .toEqual({ machine: 'ROMA-2', treatedAreaHa: '3', reason: 'typo' });
    expect(correctionBody(stored, 'again', stored)).toEqual({ reason: 'again' });
  });
  it('product and number, dose and unit, go together', () => {
    expect(correctionBody({ ...stored, productRate: '3' }, 'x', stored)).toEqual({ productRate: '3', productRateUnit: 'L/ha', reason: 'x' });
    expect(correctionBody({ ...stored, productName: 'B', productRegistryRef: '' }, 'x', stored)).toBe('sprayCorrection.error.fields_go_together');
  });
  it('an empty field is never sent: it does not remove anything', () => {
    expect(correctionBody(EMPTY_CORRECTION, 'x', stored)).toEqual({ reason: 'x' });
  });
  it('asks for the reason', () => {
    expect(correctionBody(stored, '  ', stored)).toBe('sprayCorrection.reasonRequired');
  });
});

describe('enclosuresMayNotFit', () => {
  it('when the area, the day or the crop changes, and only then', () => {
    const stored = { ...EMPTY_CORRECTION, treatedAreaHa: '2', date: '2026-06-30', crop_id: 'a' };
    for (const k of ['treatedAreaHa', 'date', 'crop_id']) expect(enclosuresMayNotFit({ ...stored, [k]: 'z' }, stored)).toBe(true);
    expect(enclosuresMayNotFit({ ...stored, machine: 'z' }, stored)).toBe(false);
  });
});

describe('correctionOutcome', () => {
  it('a rebuilt record, and its verdict when it moved', () => {
    expect(correctionOutcome(200, { changed: ['machine'], reregistered: true, validacion_antes: 'valido', validacion_despues: 'valido' }))
      .toEqual({ tone: 'success', keys: ['sprayCorrection.done.reregistered'] });
    expect(correctionOutcome(200, { changed: ['machine'], reregistered: true, validacion_antes: 'valido', validacion_despues: 'no_valido' }))
      .toEqual({ tone: 'warning', keys: ['sprayCorrection.done.reregistered', 'sprayCorrection.done.verdictChanged', 'sprayCorrection.verdict.no_valido'] });
  });

  it('not registered yet, nothing to do, or retry later', () => {
    expect(correctionOutcome(200, { changed: ['hasOperator'], registered: false, reregistered: false }).keys)
      .toEqual(['sprayCorrection.done.notRegistered']);
    expect(correctionOutcome(200, { changed: [], registered: true, reregistered: false }).keys)
      .toEqual(['sprayCorrection.done.nothingToDo']);
    expect(correctionOutcome(200, { changed: ['machine'], registered: true, reregistered: false, retry: true }))
      .toEqual({ tone: 'warning', keys: ['sprayCorrection.done.retry'] });
  });

  it('a CUE refusal of the rebuild is a saved correction with the refusal reason', () => {
    expect(correctionOutcome(200, { changed: ['machine'], registered: true, reregistered: false,
      cue_status: 409, cue_error: { error: 'record_in_submission' } }))
      .toEqual({ tone: 'warning', keys: ['sprayCorrection.done.cueRefused', 'siex.refused.record_in_submission'] });
  });

  it('refusals before anything is written map to their own keys', () => {
    expect(correctionOutcome(403, null).keys).toEqual(['sprayCorrection.error.forbidden']);
    for (const code of ['invalid_operator', 'not_a_completed_spraying', 'record_withdrawn', 'record_in_submission', 'cue_unavailable',
      'legacy_record_link', 'applicator_not_in_master', 'record_mismatch']) {
      expect(correctionOutcome(409, { detail: { code } }).keys).toEqual([`sprayCorrection.error.${code}`]);
    }
    expect(correctionOutcome(500, { detail: 'boom' })).toEqual({ tone: 'error', keys: ['sprayCorrection.error.generic'] });
  });
});
