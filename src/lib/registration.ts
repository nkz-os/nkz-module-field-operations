// What became of a spraying's record in CUE when it was saved.
import { SIEX_REFUSALS } from './siexRefusal';

export type RegistrationOutcome =
  | { status: 'registered'; faltan?: string[] }
  | { status: 'not_registered'; reason: string }
  | { status: 'not_confirmed' };

/** The `registration` of a saved operation; null when the answer carries none (no CUE, another type). */
export function registrationOf(body: unknown): RegistrationOutcome | null {
  const r = (body as { registration?: { status?: unknown; reason?: unknown; faltan?: unknown } } | null)?.registration;
  if (!r) return null;
  if (r.status === 'registered') {
    return { status: 'registered', faltan: Array.isArray(r.faltan) ? r.faltan : [] };
  }
  if (r.status === 'not_registered') return { status: 'not_registered', reason: String(r.reason ?? 'refused') };
  return { status: 'not_confirmed' };
}

/** The outcome of a later attempt to register. */
export function retryOutcome(status: number, body: unknown): RegistrationOutcome {
  if (status === 200) {
    const faltan = (body as { faltan?: unknown } | null)?.faltan;
    return { status: 'registered', faltan: Array.isArray(faltan) ? faltan : [] };
  }
  if (status === 403) return { status: 'not_registered', reason: 'needs_adviser' };
  const error = (body as { detail?: { error?: unknown } } | null)?.detail?.error;
  return typeof error === 'string' ? { status: 'not_registered', reason: error } : { status: 'not_confirmed' };
}

/** Translation keys of an outcome: the headline, then what explains it. */
export function outcomeKeys(o: RegistrationOutcome): string[] {
  if (o.status === 'registered') {
    return ['registration.registered', ...(o.faltan?.length ? ['registration.incomplete'] : [])];
  }
  if (o.status === 'not_confirmed') return ['registration.notConfirmed', 'registration.notConfirmedHint'];
  const { reason } = o;
  const why = reason === 'needs_adviser' || reason === 'unavailable' ? `registration.reason.${reason}`
    : (SIEX_REFUSALS as readonly string[]).includes(reason) ? `siex.refused.${reason}` : 'siex.refused.generic';
  return ['registration.notRegistered', why];
}

/** Trying again may change it: not for a withdrawn record nor for who may not register. */
export function canRetry(o: RegistrationOutcome): boolean {
  if (o.status === 'not_registered') return !['needs_adviser', 'record_withdrawn'].includes(o.reason);
  return o.status === 'not_confirmed';
}
