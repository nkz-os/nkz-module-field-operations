import { describe, expect, it } from 'vitest';
import { correctionBody, correctionOutcome, sprayCorrectionUrl, storedCorrection } from './sprayCorrection';

const REF = 'urn:nkz:cue:acme:aplicador:4';

describe('sprayCorrectionUrl', () => {
  it('is served under the cue bridge, next to registrar-siex', () => {
    expect(sprayCorrectionUrl('https://api.example/api/field-operations', 'urn:ngsi-ld:AgriParcelOperation:acme:o1'))
      .toBe('https://api.example/api/field-operations/cue/operations/urn%3Angsi-ld%3AAgriParcelOperation%3Aacme%3Ao1/spray-correction');
  });
});

describe('storedCorrection', () => {
  it('reads the operation as the broker answers it, whatever the attribute name', () => {
    expect(storedCorrection({ machine: { type: 'Property', value: [{ idmachine: 'ROMA-1' }] }, hasOperator: { type: 'Relationship', object: REF } }))
      .toEqual({ machine: 'ROMA-1', hasOperator: REF });
    expect(storedCorrection({})).toEqual({ machine: '', hasOperator: '' });
  });
});

describe('correctionBody', () => {
  it('sends the chosen values, trimmed, with the reason (the backend skips unchanged ones)', () => {
    expect(correctionBody({ machine: ' ROMA-1 ', hasOperator: REF }, ' wrong person '))
      .toEqual({ machine: 'ROMA-1', hasOperator: REF, reason: 'wrong person' });
    expect(correctionBody({ machine: 'ROMA-2', hasOperator: '' }, 'x')).toEqual({ machine: 'ROMA-2', reason: 'x' });
  });

  it('sends only what changed from the stored values, or all of them when nothing did (a retry)', () => {
    const stored = { machine: 'ROMA-1', hasOperator: REF };
    expect(correctionBody({ machine: 'ROMA-2', hasOperator: REF }, 'x', stored)).toEqual({ machine: 'ROMA-2', reason: 'x' });
    expect(correctionBody({ machine: 'ROMA-2', hasOperator: '' }, 'x', stored)).toEqual({ machine: 'ROMA-2', reason: 'x' });
    expect(correctionBody(stored, 'x', stored)).toEqual({ ...stored, reason: 'x' });
  });

  it('an empty field is never sent: it does not remove anything', () => {
    expect(correctionBody({ machine: '', hasOperator: '' }, 'x')).toBe('sprayCorrection.fieldRequired');
  });

  it('asks for the reason', () => {
    expect(correctionBody({ machine: 'ROMA-2' }, '  ')).toBe('sprayCorrection.reasonRequired');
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
