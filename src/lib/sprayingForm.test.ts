import { describe, expect, it, vi } from 'vitest';
vi.mock('@nekazari/sdk', () => ({ i18n: null }));
import { resources } from '../i18n';
import en from '../../i18n/en/translation.json';
import es from '../../i18n/es/translation.json';
import {
  bbch, chosenCrop, prepareSprayingBody, proposedStartTime, sprayErrorKey, sprayingMissing, type StandingCrops,
} from './sprayingForm';

const A = { crop_id: 'urn:ngsi-ld:AgriCrop:t:p1:a', species: 'TRZAX', role: 'main_crop', name: null };
const B = { crop_id: 'urn:ngsi-ld:AgriCrop:t:p1:b', species: 'VICSA', role: 'cover_crop', name: null };
const zoned = (crops = [A]): StandingCrops => ({ date: '2026-11-10', timeZone: 'Europe/Madrid', crops });
const FULL = { productRegistryRef: 'ES-00001', productRateUnit: 'kg/ha', treatedAreaHa: '2,5' };

describe('sprayingMissing', () => {
  it('requires the registry number, a positive treated area and, when crops stand, the crop', () => {
    expect(sprayingMissing({}, zoned([A, B]))).toEqual(['productRegistryRef', 'productRateUnit', 'treatedAreaHa', 'crop_id']);
    expect(sprayingMissing({ ...FULL, treatedAreaHa: '0' }, zoned())).toEqual(['treatedAreaHa']);
    expect(sprayingMissing({ ...FULL, crop_id: B.crop_id }, zoned([A, B]))).toEqual([]);
  });

  it('takes the only standing crop without a choice, and needs none when no crop stands or crops are unknown', () => {
    expect(sprayingMissing(FULL, zoned([A]))).toEqual([]);
    expect(sprayingMissing(FULL, zoned([]))).toEqual([]);
    expect(sprayingMissing(FULL, null)).toEqual([]);
  });
});

describe('the dose unit', () => {
  const bare = { productRegistryRef: 'ES-00001', treatedAreaHa: '2,5' };
  it('is asked for when neither the form nor the stored operation gives it', () => {
    expect(sprayingMissing(bare, zoned())).toEqual(['productRateUnit']);
    expect(sprayingMissing(bare, zoned(), { productRateUnit: '' })).toEqual(['productRateUnit']);
    expect(sprayingMissing(bare, zoned(), { productRateUnit: 'g/ha' })).toEqual([]);
  });
  it('is never invented: an empty one is not sent', () => {
    const r = prepareSprayingBody({ ...bare, productRateUnit: ' ' }, zoned());
    expect(r.ok && 'productRateUnit' in r.body).toBe(false);
  });
});

describe('prepareSprayingBody', () => {
  it('sends numbers as numbers, the start time, the stage and the crop', () => {
    const r = prepareSprayingBody({ ...FULL, startTime: '08:30', phenologicalStage: '7', productName: 'X' }, zoned());
    expect(r).toEqual({ ok: true, body: {
      productRegistryRef: 'ES-00001', productRateUnit: 'kg/ha', treatedAreaHa: 2.5, startTime: '08:30', phenologicalStage: '07',
      productName: 'X', crop_id: A.crop_id,
    } });
  });

  it('leaves empty optional fields out', () => {
    const r = prepareSprayingBody({ ...FULL, startTime: '', phenologicalStage: ' ', crop_id: '', target: '  ' }, zoned([A, B]));
    expect(r.ok && r.body).toEqual({ productRegistryRef: 'ES-00001', productRateUnit: 'kg/ha', treatedAreaHa: 2.5 });
  });
  it('sends the pest trimmed, as the catalogue names it', () => {
    const r = prepareSprayingBody({ ...FULL, target: ' Caracoles ' }, zoned());
    expect(r.ok && r.body.target).toBe('Caracoles');
  });

  it('refuses a stage that is not BBCH and a start time on a parcel without zone', () => {
    expect(prepareSprayingBody({ phenologicalStage: '100' }, zoned()))
      .toEqual({ ok: false, errorKey: 'sprayLegal.error.invalid_phenological_stage' });
    expect(prepareSprayingBody({ startTime: '08:30' }, { ...zoned(), timeZone: null }))
      .toEqual({ ok: false, errorKey: 'sprayLegal.error.parcel_timezone_missing' });
    expect(prepareSprayingBody({ startTime: '08:30' }, null))
      .toEqual({ ok: false, errorKey: 'sprayLegal.error.parcel_timezone_missing' });
  });
});

describe('bbch and chosenCrop', () => {
  it('accepts 0-99 only', () => {
    expect([bbch('0'), bbch('99'), bbch('07'), bbch('100'), bbch('-1'), bbch('a'), bbch('')]).toEqual([0, 99, 7, null, null, null, null]);
  });
  it('prefers the user choice when it stands that day', () => {
    expect(chosenCrop({ crop_id: B.crop_id }, zoned([A, B]))).toBe(B.crop_id);
    expect(chosenCrop({}, zoned([A, B]))).toBe('');
  });
  it('ignores a choice made for another day', () => {
    expect(chosenCrop({ crop_id: B.crop_id }, zoned([A]))).toBe(A.crop_id);
    expect(chosenCrop({ crop_id: B.crop_id }, zoned([]))).toBe('');
    expect(chosenCrop({ crop_id: B.crop_id }, null)).toBe('');
    expect(sprayingMissing({ ...FULL, crop_id: B.crop_id }, zoned([A, { ...B, crop_id: 'urn:c' }]))).toEqual(['crop_id']);
    const r = prepareSprayingBody({ ...FULL, crop_id: B.crop_id }, zoned([]));
    expect(r.ok && r.body.crop_id).toBeUndefined();
  });
});

describe('proposedStartTime', () => {
  const op = (at: string) => ({ startedAt: { value: { '@value': at } } });

  it('offers the start button moment in the parcel zone', () => {
    expect(proposedStartTime(op('2026-11-10T07:41:12Z'), 'Europe/Madrid', '2026-11-10')).toBe('08:41');
    expect(proposedStartTime({ startedAt: { value: '2026-06-29T22:30:00Z' } }, 'Europe/Madrid', '2026-06-30')).toBe('00:30');
  });

  it('offers nothing without a zone, without a start, or when the start fell on another day', () => {
    expect(proposedStartTime(op('2026-11-10T07:41:12Z'), null, '2026-11-10')).toBe('');
    expect(proposedStartTime({}, 'Europe/Madrid', '2026-11-10')).toBe('');
    expect(proposedStartTime(op('2026-11-09T07:41:12Z'), 'Europe/Madrid', '2026-11-10')).toBe('');
    expect(proposedStartTime(op('not a date'), 'Europe/Madrid', '2026-11-10')).toBe('');
    expect(proposedStartTime(op('2026-11-10T07:41:12Z'), 'Mars/Olympus', '2026-11-10')).toBe('');
  });
});

describe('sprayErrorKey', () => {
  it('maps the API codes of the legal fields and nothing else', () => {
    expect(sprayErrorKey('crop_not_standing')).toBe('sprayLegal.error.crop_not_standing');
    expect(sprayErrorKey('future_date')).toBeNull();
    expect(sprayErrorKey(undefined)).toBeNull();
  });
});

describe('sprayLegal strings', () => {
  const keys = (o: unknown, p = ''): string[] => Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
    v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]);
  const runtime = resources as Record<string, Record<string, unknown>>;

  it('es and en carry the same keys at runtime and in the translation files', () => {
    const ref = keys(runtime['en'].sprayLegal).sort();
    expect(ref.length).toBeGreaterThan(10);
    expect(keys(runtime['es'].sprayLegal).sort()).toEqual(ref);
    expect(keys((en as Record<string, unknown>).sprayLegal).sort()).toEqual(ref);
    expect(keys((es as Record<string, unknown>).sprayLegal).sort()).toEqual(ref);
    expect((en as Record<string, any>).sprayLegal.crop).toBe((runtime['en'].sprayLegal as Record<string, string>).crop);
  });

  it('every error code has a string', () => {
    for (const code of ['invalid_start_time', 'parcel_timezone_missing', 'parcel_timezone_invalid', 'crop_not_standing',
      'invalid_phenological_stage', 'crop_data_unavailable', 'invalid_operator', 'applicator_needs_master']) {
      expect(sprayErrorKey(code)).not.toBeNull();
      expect(typeof (runtime['es'].sprayLegal as Record<string, Record<string, string>>).error[code]).toBe('string');
    }
  });
});

describe('prepareSprayingBody: equipment and applicator', () => {
  it('sends them trimmed, and nothing when empty', () => {
    const ok = prepareSprayingBody({ machine: ' R-1 ', hasOperator: ' urn:nkz:cue:acme:aplicador:4 ' }, null);
    expect(ok).toEqual({ ok: true, body: { machine: 'R-1', hasOperator: 'urn:nkz:cue:acme:aplicador:4' } });
    expect(prepareSprayingBody({ machine: ' ', hasOperator: '' }, null)).toEqual({ ok: true, body: {} });
  });
  it('maps the applicator refusals', () => {
    expect(sprayErrorKey('invalid_operator')).toBe('sprayLegal.error.invalid_operator');
    expect(sprayErrorKey('applicator_needs_master')).toBe('sprayLegal.error.applicator_needs_master');
  });
});

describe('efficacy and remarks of a completion', () => {
  it('go trimmed, and not at all when empty', () => {
    const one = prepareSprayingBody({ efficacy: 'good', notes: ' n ' }, null);
    expect(one.ok && one.body).toMatchObject({ efficacy: 'good', notes: 'n' });
    const none = prepareSprayingBody({ efficacy: '', notes: ' ' }, null);
    expect(none.ok && Object.keys(none.body)).toEqual([]);
  });
});

describe('pest and applicator where the tenant has CUE', () => {
  const cue = { target: true, hasOperator: true };
  it('are missing until given, here or on the stored operation', () => {
    expect(sprayingMissing(FULL, zoned(), undefined, cue)).toEqual(['target', 'hasOperator']);
    expect(sprayingMissing({ ...FULL, target: ' ', hasOperator: '' }, zoned(), undefined, cue)).toEqual(['target', 'hasOperator']);
    expect(sprayingMissing({ ...FULL, target: 'Oidio', hasOperator: 'urn:a' }, zoned(), undefined, cue)).toEqual([]);
    expect(sprayingMissing(FULL, zoned(), { target: 'Oidio', hasOperator: 'urn:a' }, cue)).toEqual([]);
  });
  it('are not asked for otherwise, and equipment never is', () => {
    expect(sprayingMissing(FULL, zoned())).toEqual([]);
    expect(sprayingMissing({ ...FULL, target: 'Oidio' }, zoned(), undefined, { target: true, hasOperator: false })).toEqual([]);
  });
});
