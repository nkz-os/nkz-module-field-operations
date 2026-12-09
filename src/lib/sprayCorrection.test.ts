import { describe, expect, it } from 'vitest';
import { correctionBody, correctionOutcome, sprayCorrectionUrl } from './sprayCorrection';

const REF = 'urn:nkz:cue:acme:aplicador:4';
const STORED = { machine: 'ROMA-1', hasOperator: '' };

describe('sprayCorrectionUrl', () => {
  it('is served under the cue bridge, next to registrar-siex', () => {
    expect(sprayCorrectionUrl('https://api.example/api/field-operations', 'urn:ngsi-ld:AgriParcelOperation:acme:o1'))
      .toBe('https://api.example/api/field-operations/cue/operations/urn%3Angsi-ld%3AAgriParcelOperation%3Aacme%3Ao1/spray-correction');
  });
});

describe('correctionBody', () => {
  it('sends only what changed, trimmed, with the reason', () => {
    expect(correctionBody({ machine: ' ROMA-1 ', hasOperator: REF }, ' wrong person ', STORED))
      .toEqual({ hasOperator: REF, reason: 'wrong person' });
    expect(correctionBody({ machine: 'ROMA-2', hasOperator: '' }, 'x', STORED)).toEqual({ machine: 'ROMA-2', reason: 'x' });
  });

  it('nothing changed or emptied is not a correction', () => {
    expect(correctionBody({ machine: 'ROMA-1', hasOperator: '' }, 'x', STORED)).toBe('sprayCorrection.nothingChanged');
    expect(correctionBody({ machine: '', hasOperator: '' }, 'x', STORED)).toBe('sprayCorrection.nothingChanged');
  });

  it('asks for the reason', () => {
    expect(correctionBody({ machine: 'ROMA-2' }, '  ', STORED)).toBe('sprayCorrection.reasonRequired');
  });
});

describe('correctionOutcome', () => {
  it('says whether the CUE record was rebuilt', () => {
    expect(correctionOutcome(200, { corrected: true, reregistered: true, registered: true }))
      .toEqual({ key: 'sprayCorrection.done.reregistered', ok: true });
    expect(correctionOutcome(200, { corrected: true, reregistered: false, registered: false }))
      .toEqual({ key: 'sprayCorrection.done.notRegistered', ok: true });
  });

  it('a CUE refusal is a saved correction with the refusal reason', () => {
    const o = correctionOutcome(200, { corrected: true, reregistered: false, registered: true,
      cue_status: 409, cue_error: { error: 'record_in_submission' } });
    expect(o).toEqual({ key: 'sprayCorrection.done.cueRefused', ok: true, refusal: 'siex.refused.record_in_submission' });
  });

  it('errors map to their own keys, unknown ones to the generic one', () => {
    expect(correctionOutcome(403, null).key).toBe('sprayCorrection.error.forbidden');
    expect(correctionOutcome(422, { detail: { code: 'invalid_operator' } }).key).toBe('sprayCorrection.error.invalid_operator');
    expect(correctionOutcome(409, { detail: { code: 'not_a_completed_spraying' } }).key)
      .toBe('sprayCorrection.error.not_a_completed_spraying');
    expect(correctionOutcome(502, { detail: 'boom' })).toEqual({ key: 'sprayCorrection.error.generic', ok: false });
  });
});
