// Correct a completed spraying (every register field but the parcel), then let the backend rebuild its CUE record.
import { SENSOR_OPERATION_MANAGER_ROLES } from './sensorOperation';
import { siexRefusalKey } from './siexRefusal';
import { attr, sprayingSummary, text } from './sprayingSummary';

/** Roles that may correct: the same as for sensor operations (the backend checks the same rule). */
export const SPRAY_CORRECTION_ROLES = SENSOR_OPERATION_MANAGER_ROLES;

/** The web route; the backend serves it under its cue bridge (`/cue`), next to `registrar-siex`. */
export function sprayCorrectionUrl(apiBase: string, operationId: string): string {
  return `${apiBase}/cue/operations/${encodeURIComponent(operationId)}/spray-correction`;
}

/** The correctable fields as the form holds them (all text; empty = none). */
export interface CorrectionForm {
  productName: string;
  productRegistryRef: string;
  productRate: string;
  productRateUnit: string;
  target: string;
  treatedAreaHa: string;
  date: string;
  startTime: string;
  phenologicalStage: string;
  crop_id: string;
  machine: string;
  hasOperator: string;
}

export const EMPTY_CORRECTION: CorrectionForm = {
  productName: '', productRegistryRef: '', productRate: '', productRateUnit: '', target: '', treatedAreaHa: '', date: '',
  startTime: '', phenologicalStage: '', crop_id: '', machine: '', hasOperator: '',
};

export type CorrectionBody = { reason: string } & Partial<Record<keyof CorrectionForm, string>>;

/** The parcel of an operation, under its current or its legacy name. */
export function parcelOf(operation: Record<string, unknown>): string {
  return text(attr(operation, 'hasAgriParcel') ?? attr(operation, 'refAgriParcel')) ?? '';
}

/** The day of a stored spraying, as the backend reads it: the local day of a start time the user gave,
 * else the date of its stamp. */
export function correctionDay(operation: Record<string, unknown>, timeZone: string | null): string {
  const started = text(attr(operation, 'startedAt'));
  if (timeZone && started && text(attr(operation, 'timeSource')) === 'user') {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(started));
    } catch {
      // fall through to the stamp
    }
  }
  return (text(attr(operation, 'endedAt')) ?? started ?? '').slice(0, 10);
}

/** The correctable fields as the operation holds them, read as its summary shows them. */
export function storedCorrection(operation: Record<string, unknown>, timeZone: string | null = null): CorrectionForm {
  const s = sprayingSummary(operation, timeZone ?? undefined);
  return {
    productName: s.product ?? '',
    productRegistryRef: s.registry ?? '',
    productRate: text(attr(operation, 'productRate')) ?? '',
    productRateUnit: text(attr(operation, 'productRateUnit')) ?? '',
    target: s.target ?? '',
    treatedAreaHa: text(attr(operation, 'treatedAreaHa')) ?? '',
    date: correctionDay(operation, timeZone),
    startTime: timeZone ? s.startTime ?? '' : '',
    phenologicalStage: s.bbch ?? '',
    crop_id: s.cropId ?? text(attr(operation, 'refAgriCrop')) ?? '',
    machine: s.equipment ?? '',
    hasOperator: s.operatorRef ?? '',
  };
}

const FIELDS = Object.keys(EMPTY_CORRECTION) as (keyof CorrectionForm)[];
const PAIRS: [keyof CorrectionForm, keyof CorrectionForm][] = [['productName', 'productRegistryRef'], ['productRate', 'productRateUnit']];

/** The request body, or the translation key of what is missing. Empty fields are left as stored (never removed).
 * Only what differs from `stored` (read when the form opened) is sent, so a field the user did not touch is never
 * written back. With no difference only the reason goes: the backend then repairs a CUE record that lags. */
export function correctionBody(form: CorrectionForm, reason: string, stored: CorrectionForm): CorrectionBody | string {
  if (!reason.trim()) return 'sprayCorrection.reasonRequired';
  const body: CorrectionBody = { reason: reason.trim() };
  for (const k of FIELDS) {
    const value = form[k].trim();
    if (value && value !== stored[k].trim()) body[k] = value;
  }
  for (const [a, b] of PAIRS) {
    if (body[a] === undefined && body[b] === undefined) continue;
    const [first, second] = [form[a].trim(), form[b].trim()];
    if (!first || !second) return 'sprayCorrection.error.fields_go_together';
    body[a] = first;
    body[b] = second;
  }
  return body;
}

/** The enclosures confirmed in the CUE record stay as they were, and may no longer fit. */
export function enclosuresMayNotFit(form: CorrectionForm, stored: CorrectionForm): boolean {
  return (['treatedAreaHa', 'date', 'crop_id'] as const).some((k) => form[k].trim() !== '' && form[k].trim() !== stored[k].trim());
}

/** error: nothing was saved. warning: saved, but the CUE record did not follow or no longer holds. */
export type CorrectionTone = 'success' | 'warning' | 'error';

export interface CorrectionOutcome {
  tone: CorrectionTone;
  /** Translation keys, shown in order. */
  keys: string[];
}

export const ERRORS = ['invalid_operator', 'applicator_needs_master', 'not_a_completed_spraying', 'record_withdrawn',
  'record_in_submission', 'cue_unavailable', 'legacy_record_link', 'applicator_not_in_master', 'record_mismatch',
  'fields_go_together', 'invalid_number', 'invalid_text', 'invalid_unit', 'invalid_date', 'future_date', 'invalid_start_time',
  'parcel_timezone_missing', 'parcel_timezone_invalid', 'crop_not_standing', 'no_crop_that_day', 'crop_data_unavailable',
  'invalid_phenological_stage', 'invalid_reason', 'invalid_efficacy', 'invalid_notes'];
const VERDICTS = ['valido', 'no_valido', 'no_validado'];

/** What to tell the user about the answer of a correction, or of an assessment (same answer, its own words). */
export function correctionOutcome(status: number, body: unknown, group: 'sprayCorrection' | 'sprayAssess' = 'sprayCorrection'): CorrectionOutcome {
  if (status === 403) return { tone: 'error', keys: ['sprayCorrection.error.forbidden'] };
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (status < 200 || status >= 300) {
    const detail = b.detail;
    const code = detail && typeof detail === 'object' ? (detail as Record<string, unknown>).code : undefined;
    return { tone: 'error', keys: [typeof code === 'string' && ERRORS.includes(code) ? `sprayCorrection.error.${code}` : 'sprayCorrection.error.generic'] };
  }
  const changed = Array.isArray(b.changed) && b.changed.length > 0;
  if (b.reregistered === true) {
    const keys = [`${group}.done.reregistered`];
    // The rebuild judges the whole treatment again against today's catalogue: say when the verdict moved.
    const after = b.validacion_despues;
    if (typeof after === 'string' && VERDICTS.includes(after) && after !== b.validacion_antes) {
      keys.push('sprayCorrection.done.verdictChanged', `sprayCorrection.verdict.${after}`);
      if (after !== 'valido') return { tone: 'warning', keys };
    }
    return { tone: 'success', keys };
  }
  if (b.retry === true) return { tone: 'warning', keys: [`${group}.done.retry`] };
  if (b.cue_status !== undefined) {
    return { tone: 'warning', keys: [`${group}.done.cueRefused`, siexRefusalKey({ detail: b.cue_error }, Number(b.cue_status))] };
  }
  if (b.registered === false) return { tone: 'success', keys: [changed ? `${group}.done.notRegistered` : `${group}.done.nothingToDo`] };
  return { tone: 'success', keys: [`${group}.done.nothingToDo`] };
}
