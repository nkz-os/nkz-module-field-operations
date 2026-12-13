// What became of a spraying's record in CUE when it was saved.
import { SIEX_REFUSALS } from './siexRefusal';

/** CUE's judgement of a record against the catalogue: it stores one judged not valid (PND-598). */
export const VERDICTS = ['valido', 'no_valido', 'no_validado'] as const;
export type Verdict = typeof VERDICTS[number];

export type RegistrationOutcome =
  | { status: 'registered'; faltan?: string[]; verdict?: Verdict }
  | { status: 'not_registered'; reason: string }
  | { status: 'not_confirmed' };

/** The `registration` of a saved operation; null when the answer carries none (no CUE, another type). */
export function registrationOf(body: unknown): RegistrationOutcome | null {
  const r = (body as { registration?: { status?: unknown; reason?: unknown; faltan?: unknown; validacion_estado?: unknown } } | null)?.registration;
  if (!r) return null;
  if (r.status === 'registered') return registered(r);
  if (r.status === 'not_registered') return { status: 'not_registered', reason: String(r.reason ?? 'refused') };
  return { status: 'not_confirmed' };
}

function registered(r: { faltan?: unknown; validacion_estado?: unknown }): RegistrationOutcome {
  const verdict = (VERDICTS as readonly unknown[]).includes(r.validacion_estado) ? r.validacion_estado as Verdict : undefined;
  return { status: 'registered', faltan: Array.isArray(r.faltan) ? r.faltan : [], ...(verdict ? { verdict } : {}) };
}

/** The outcome of a later attempt to register. */
export function retryOutcome(status: number, body: unknown): RegistrationOutcome {
  if (status === 200) return registered((body ?? {}) as Record<string, unknown>);
  if (status === 403) return { status: 'not_registered', reason: 'needs_adviser' };
  const error = (body as { detail?: { error?: unknown } } | null)?.detail?.error;
  return typeof error === 'string' ? { status: 'not_registered', reason: error } : { status: 'not_confirmed' };
}

/** Translation keys of an outcome: the headline, then what explains it. */
export function outcomeKeys(o: RegistrationOutcome): string[] {
  if (o.status === 'registered') {
    const missing = o.faltan?.length ? ['registration.incomplete'] : [];
    if (o.verdict === 'no_valido') return ['registration.registeredNotValid', 'registration.reviewInCue', ...missing];
    if (o.verdict === 'no_validado') return ['registration.registeredNotJudged', 'registration.reviewInCue', ...missing];
    return ['registration.registered', ...missing];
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

/** The colour of the headline: only a record registered and not judged invalid or unjudged is a plain success. */
export function registrationTone(o: RegistrationOutcome): 'success' | 'warning' {
  return o.status === 'registered' && o.verdict !== 'no_valido' && o.verdict !== 'no_validado' ? 'success' : 'warning';
}

/** The legal fields CUE says the record lacks (keys under `registration.field`; an unknown one is shown as is). */
export function missingFields(o: RegistrationOutcome): string[] {
  return o.status === 'registered' ? (o.faltan ?? []).filter((f): f is string => typeof f === 'string') : [];
}
