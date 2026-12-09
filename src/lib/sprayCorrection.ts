// Correct the applicator and the equipment of a completed spraying (the only fields that change after
// completion), then let the backend rebuild its CUE record.
import { SENSOR_OPERATION_MANAGER_ROLES } from './sensorOperation';
import { siexRefusalKey } from './siexRefusal';

/** Roles that may correct: the same as for sensor operations (the backend checks the same rule). */
export const SPRAY_CORRECTION_ROLES = SENSOR_OPERATION_MANAGER_ROLES;

/** The web route; the backend serves it under its cue bridge (`/cue`), next to `registrar-siex`. */
export function sprayCorrectionUrl(apiBase: string, operationId: string): string {
  return `${apiBase}/cue/operations/${encodeURIComponent(operationId)}/spray-correction`;
}

export type CorrectionBody = { machine?: string; hasOperator?: string; reason: string };

/** The request body, or the translation key of what is missing. Empty fields are left as stored (never removed).
 * Unchanged values are sent too: the backend writes nothing for them, and rebuilds a CUE record that lags. */
export function correctionBody(form: Record<string, unknown>, reason: string): CorrectionBody | string {
  const text = (raw: unknown) => (typeof raw === 'string' ? raw.trim() : '');
  const machine = text(form.machine);
  const hasOperator = text(form.hasOperator);
  if (!machine && !hasOperator) return 'sprayCorrection.fieldRequired';
  if (!reason.trim()) return 'sprayCorrection.reasonRequired';
  const body: CorrectionBody = { reason: reason.trim() };
  if (machine) body.machine = machine;
  if (hasOperator) body.hasOperator = hasOperator;
  return body;
}

export interface CorrectionOutcome {
  ok: boolean;
  /** Translation keys, shown in order. */
  keys: string[];
}

const ERRORS = ['invalid_operator', 'applicator_needs_master', 'not_a_completed_spraying', 'record_withdrawn',
  'record_in_submission', 'cue_unavailable', 'legacy_record_link', 'applicator_not_in_master', 'record_mismatch'];
const VERDICTS = ['valido', 'no_valido', 'no_validado'];

/** What to tell the user about the answer of a correction. */
export function correctionOutcome(status: number, body: unknown): CorrectionOutcome {
  if (status === 403) return { ok: false, keys: ['sprayCorrection.error.forbidden'] };
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (status < 200 || status >= 300) {
    const detail = b.detail;
    const code = detail && typeof detail === 'object' ? (detail as Record<string, unknown>).code : undefined;
    return { ok: false, keys: [typeof code === 'string' && ERRORS.includes(code) ? `sprayCorrection.error.${code}` : 'sprayCorrection.error.generic'] };
  }
  const changed = Array.isArray(b.changed) && b.changed.length > 0;
  if (b.reregistered === true) {
    const keys = ['sprayCorrection.done.reregistered'];
    // The rebuild judges the whole treatment again against today's catalogue: say when the verdict moved.
    const after = b.validacion_despues;
    if (typeof after === 'string' && VERDICTS.includes(after) && after !== b.validacion_antes) {
      keys.push('sprayCorrection.done.verdictChanged', `sprayCorrection.verdict.${after}`);
    }
    return { ok: true, keys };
  }
  if (b.retry === true) return { ok: true, keys: ['sprayCorrection.done.retry'] };
  if (b.cue_status !== undefined) {
    return { ok: true, keys: ['sprayCorrection.done.cueRefused', siexRefusalKey({ detail: b.cue_error }, Number(b.cue_status))] };
  }
  if (b.registered === false) return { ok: true, keys: [changed ? 'sprayCorrection.done.notRegistered' : 'sprayCorrection.done.nothingToDo'] };
  return { ok: true, keys: ['sprayCorrection.done.nothingToDo'] };
}
