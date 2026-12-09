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

/** The request body, or the translation key of what is missing. An empty field is left as stored. */
export function correctionBody(
  form: Record<string, unknown>, reason: string, stored: { machine: string; hasOperator: string },
): CorrectionBody | string {
  const text = (raw: unknown) => (typeof raw === 'string' ? raw.trim() : '');
  const machine = text(form.machine);
  const hasOperator = text(form.hasOperator);
  // Only what changed is sent: the backend logs each field it writes.
  const newMachine = machine && machine !== stored.machine ? machine : '';
  const newOperator = hasOperator && hasOperator !== stored.hasOperator ? hasOperator : '';
  if (!newMachine && !newOperator) return 'sprayCorrection.nothingChanged';
  if (!reason.trim()) return 'sprayCorrection.reasonRequired';
  const body: CorrectionBody = { reason: reason.trim() };
  if (newMachine) body.machine = newMachine;
  if (newOperator) body.hasOperator = newOperator;
  return body;
}

/** Translation key (and its options) for the answer of a correction. */
export function correctionOutcome(status: number, body: unknown): { key: string; ok: boolean; refusal?: string } {
  if (status === 403) return { key: 'sprayCorrection.error.forbidden', ok: false };
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (status < 200 || status >= 300) {
    const detail = b.detail;
    const code = detail && typeof detail === 'object' ? (detail as Record<string, unknown>).code : undefined;
    const known = ['invalid_operator', 'applicator_needs_master', 'not_a_completed_spraying'];
    return { key: typeof code === 'string' && known.includes(code) ? `sprayCorrection.error.${code}` : 'sprayCorrection.error.generic', ok: false };
  }
  if (b.reregistered === true) return { key: 'sprayCorrection.done.reregistered', ok: true };
  if (b.registered === false) return { key: 'sprayCorrection.done.notRegistered', ok: true };
  // Saved, but CUE refused to rebuild the record: say why, with the same reasons as registering.
  return { key: 'sprayCorrection.done.cueRefused', ok: true, refusal: siexRefusalKey({ detail: b.cue_error }, Number(b.cue_status)) };
}
