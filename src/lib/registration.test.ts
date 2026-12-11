import { describe, expect, it, vi } from 'vitest';
vi.mock('@nekazari/sdk', () => ({ i18n: null }));
import { resources } from '../i18n';
import { canRetry, outcomeKeys, registrationOf, retryOutcome, type RegistrationOutcome } from './registration';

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
