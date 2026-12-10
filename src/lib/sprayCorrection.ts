// Correct the applicator and the equipment of a completed spraying (the only fields that change after
// completion), then let the backend rebuild its CUE record.
import { SENSOR_OPERATION_MANAGER_ROLES } from './sensorOperation';
import { siexRefusalKey } from './siexRefusal';
import { sprayingSummary } from './sprayingSummary';

/** Roles that may correct: the same as for sensor operations (the backend checks the same rule). */
export const SPRAY_CORRECTION_ROLES = SENSOR_OPERATION_MANAGER_ROLES;

/** The web route; the backend serves it under its cue bridge (`/cue`), next to `registrar-siex`. */
export function sprayCorrectionUrl(apiBase: string, operationId: string): string {
  return `${apiBase}/cue/operations/${encodeURIComponent(operationId)}/spray-correction`;
}

export type CorrectionBody = { machine?: string; hasOperator?: string; reason: string };

/** The two correctable fields as the operation holds them, read as its summary shows them. */
export function storedCorrection(operation: Record<string, unknown>): { machine: string; hasOperator: string } {
  const s = sprayingSummary(operation);
  return { machine: s.equipment ?? '', hasOperator: s.operatorRef ?? '' };
}

/** The request body, or the translation key of what is missing. Empty fields are left as stored (never removed).
 * Only what differs from `stored` (read when the form opened) is sent, so a field the user did not touch is never
 * written back. With no difference the values go as they are: the backend then only rebuilds a CUE record that lags. */
export function correctionBody(
  form: Record<string, unknown>, reason: string, stored: Record<string, unknown> = {},
): CorrectionBody | string {
  const text = (raw: unknown) => (typeof raw === 'string' ? raw.trim() : '');
  const machine = text(form.machine);
  const hasOperator = text(form.hasOperator);
  if (!machine && !hasOperator) return 'sprayCorrection.fieldRequired';
  if (!reason.trim()) return 'sprayCorrection.reasonRequired';
  const body: CorrectionBody = { reason: reason.trim() };
  const machineChanged = machine !== '' && machine !== text(stored.machine);
  const operatorChanged = hasOperator !== '' && hasOperator !== text(stored.hasOperator);
  const unchanged = !machineChanged && !operatorChanged;
  if (machine && (machineChanged || unchanged)) body.machine = machine;
  if (hasOperator && (operatorChanged || unchanged)) body.hasOperator = hasOperator;
  return body;
}

/** error: nothing was saved. warning: saved, but the CUE record did not follow or no longer holds. */
export type CorrectionTone = 'success' | 'warning' | 'error';

export interface CorrectionOutcome {
  tone: CorrectionTone;
  /** Translation keys, shown in order. */
  keys: string[];
}

const ERRORS = ['invalid_operator', 'applicator_needs_master', 'not_a_completed_spraying', 'record_withdrawn',
  'record_in_submission', 'cue_unavailable', 'legacy_record_link', 'applicator_not_in_master', 'record_mismatch'];
const VERDICTS = ['valido', 'no_valido', 'no_validado'];

/** What to tell the user about the answer of a correction. */
export function correctionOutcome(status: number, body: unknown): CorrectionOutcome {
  if (status === 403) return { tone: 'error', keys: ['sprayCorrection.error.forbidden'] };
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (status < 200 || status >= 300) {
    const detail = b.detail;
    const code = detail && typeof detail === 'object' ? (detail as Record<string, unknown>).code : undefined;
    return { tone: 'error', keys: [typeof code === 'string' && ERRORS.includes(code) ? `sprayCorrection.error.${code}` : 'sprayCorrection.error.generic'] };
  }
  const changed = Array.isArray(b.changed) && b.changed.length > 0;
  if (b.reregistered === true) {
    const keys = ['sprayCorrection.done.reregistered'];
    // The rebuild judges the whole treatment again against today's catalogue: say when the verdict moved.
    const after = b.validacion_despues;
    if (typeof after === 'string' && VERDICTS.includes(after) && after !== b.validacion_antes) {
      keys.push('sprayCorrection.done.verdictChanged', `sprayCorrection.verdict.${after}`);
      if (after !== 'valido') return { tone: 'warning', keys };
    }
    return { tone: 'success', keys };
  }
  if (b.retry === true) return { tone: 'warning', keys: ['sprayCorrection.done.retry'] };
  if (b.cue_status !== undefined) {
    return { tone: 'warning', keys: ['sprayCorrection.done.cueRefused', siexRefusalKey({ detail: b.cue_error }, Number(b.cue_status))] };
  }
  if (b.registered === false) return { tone: 'success', keys: [changed ? 'sprayCorrection.done.notRegistered' : 'sprayCorrection.done.nothingToDo'] };
  return { tone: 'success', keys: ['sprayCorrection.done.nothingToDo'] };
}
