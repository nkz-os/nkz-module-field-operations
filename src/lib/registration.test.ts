import { describe, expect, it, vi } from 'vitest';
vi.mock('@nekazari/sdk', () => ({ i18n: null }));
import { resources } from '../i18n';
import {
  canRetry, missingFields, outcomeKeys, registrationOf, registrationTone, retryOutcome, type RegistrationOutcome,
} from './registration';

const OUTCOMES: RegistrationOutcome[] = [
  { status: 'registered', faltan: [] },
  { status: 'registered', faltan: ['aplicador'] },
  { status: 'not_confirmed' },
  ...['needs_adviser', 'unavailable', 'record_withdrawn', 'one_product_per_operation', 'something_new']
    .map((reason) => ({ status: 'not_registered' as const, reason })),
];

describe('registration outcome', () => {
  it('reads the answer, and an unknown status is never taken for registered', () => {
    expect(registrationOf({ registration: { status: 'registered', faltan: ['bbch'] } })).toEqual({ status: 'registered', faltan: ['bbch'] });
    expect(registrationOf({ registration: { status: 'not_registered', reason: 'unavailable' } }))
      .toEqual({ status: 'not_registered', reason: 'unavailable' });
    expect(registrationOf({ registration: { status: 'later' } })).toEqual({ status: 'not_confirmed' });
    for (const none of [null, {}, { status: {} }]) expect(registrationOf(none)).toBeNull();
  });

  it('a retry is registered only on 200, and unconfirmed when the failure says nothing', () => {
    expect(retryOutcome(200, { siex_id: 'x' })).toEqual({ status: 'registered', faltan: [] });
    expect(retryOutcome(410, { detail: { error: 'record_withdrawn' } })).toEqual({ status: 'not_registered', reason: 'record_withdrawn' });
    expect(retryOutcome(403, null)).toEqual({ status: 'not_registered', reason: 'needs_adviser' });
    expect(retryOutcome(502, { detail: 'boom' })).toEqual({ status: 'not_confirmed' });
  });

  it('offers another try only when it can change the outcome', () => {
    expect(OUTCOMES.filter(canRetry).map((o) => ('reason' in o ? o.reason : o.status)))
      .toEqual(['not_confirmed', 'unavailable', 'one_product_per_operation', 'something_new']);
  });

  for (const lang of ['es', 'en'] as const) {
    it(`${lang} has every string`, () => {
      const text = (key: string) => key.split('.').reduce<any>((o, k) => o?.[k], resources[lang]);
      for (const key of [...OUTCOMES.flatMap(outcomeKeys), 'registration.retry', 'siex.registerCue', 'close', 'saving']) {
        expect(typeof text(key), key).toBe('string');
      }
    });
  }
});

describe('the verdict CUE gave the record (PND-598)', () => {
  it('is read on registration after saving and on registering again', () => {
    expect(registrationOf({ registration: { status: 'registered', faltan: [], validacion_estado: 'no_valido' } }))
      .toEqual({ status: 'registered', faltan: [], verdict: 'no_valido' });
    expect(retryOutcome(200, { faltan: ['dosis'], validacion_estado: 'no_validado' }))
      .toEqual({ status: 'registered', faltan: ['dosis'], verdict: 'no_validado' });
  });
  it('an unknown or absent verdict is not invented', () => {
    expect(registrationOf({ registration: { status: 'registered', faltan: [] } })).toEqual({ status: 'registered', faltan: [] });
    expect(retryOutcome(200, { faltan: [], validacion_estado: 'otro' })).toEqual({ status: 'registered', faltan: [] });
  });
  it('a record judged not valid, or not judged, is never headlined as a plain success', () => {
    expect(outcomeKeys({ status: 'registered', verdict: 'no_valido' })[0]).toBe('registration.registeredNotValid');
    expect(outcomeKeys({ status: 'registered', verdict: 'no_valido' })).toContain('registration.reviewInCue');
    expect(outcomeKeys({ status: 'registered', verdict: 'no_validado' })[0]).toBe('registration.registeredNotJudged');
    expect(registrationTone({ status: 'registered', verdict: 'no_valido' })).toBe('warning');
    expect(registrationTone({ status: 'registered', verdict: 'no_validado' })).toBe('warning');
    // Negative control: a valid record is still the plain success.
    expect(outcomeKeys({ status: 'registered', verdict: 'valido', faltan: [] })).toEqual(['registration.registered']);
    expect(registrationTone({ status: 'registered', verdict: 'valido' })).toBe('success');
    expect(registrationTone({ status: 'not_confirmed' })).toBe('warning');
  });
  it('names each missing legal field', () => {
    expect(missingFields({ status: 'registered', faltan: ['aplicador', 'equipo'] })).toEqual(['aplicador', 'equipo']);
    expect(missingFields({ status: 'not_confirmed' })).toEqual([]);
  });
});

describe('verdict and missing-field strings', () => {
  const FIELDS = ['numero_registro', 'dosis', 'unidad_dosis', 'superficie_tratada_ha', 'cultivo_o_situacion', 'cultivo',
    'recintos_tratados', 'aplicador', 'equipo', 'lote', 'cantidad_semilla_kg'];  // CUE legal_copy.missing*
  for (const lang of ['es', 'en'] as const) {
    it(`${lang} has them`, () => {
      const text = (key: string) => key.split('.').reduce<any>((o, k) => o?.[k], resources[lang]);
      const keys = [...(['no_valido', 'no_validado', 'valido'] as const)
        .flatMap((verdict) => outcomeKeys({ status: 'registered', verdict, faltan: ['x'] })),
        'registration.missingFields', ...FIELDS.map((f) => `registration.field.${f}`)];
      for (const key of keys) expect(typeof text(key), key).toBe('string');
    });
  }
});
