/** The legal-register fields of a spraying completion (Reg. (EU) 2023/564): pure helpers for the form. */

import type { CueRequired } from './sprayMasters';

export interface StandingCrop {
  crop_id: string;
  species: string | null;
  role: string;
  name: string | null;
}

export interface StandingCrops {
  date: string;
  /** IANA zone of the parcel; null when unset, and then no start time can be given. */
  timeZone: string | null;
  crops: StandingCrop[];
}

/** Fields the web form requires before completing a spraying (the API itself accepts them missing). */
export type SprayRequired = 'productRegistryRef' | 'productRateUnit' | 'treatedAreaHa' | 'crop_id' | 'target' | 'hasOperator';

function text(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : raw == null ? '' : String(raw).trim();
}

function num(raw: unknown): number | undefined {
  const s = text(raw).replace(',', '.');
  const v = Number(s);
  return s !== '' && Number.isFinite(v) ? v : undefined;
}

/**
 * The crop to send: the user's choice when it stands on the current day, or the only standing crop.
 * A choice made for another day (the date changed since) is ignored, never sent.
 */
export function chosenCrop(form: Record<string, unknown>, standing: StandingCrops | null): string {
  if (!standing) return '';
  const picked = text(form.crop_id);
  if (picked && standing.crops.some((c) => c.crop_id === picked)) return picked;
  return standing.crops.length === 1 ? standing.crops[0].crop_id : '';
}

/** Required fields still missing; the crop is required only when some crop stands that day, and the dose unit
 *  when neither the form nor the stored operation gives it. ``cue``: what a tenant with CUE is asked for besides. */
export function sprayingMissing(
  form: Record<string, unknown>,
  standing: StandingCrops | null,
  stored?: { productRateUnit?: string; target?: string; hasOperator?: string },
  cue?: CueRequired,
): SprayRequired[] {
  const missing: SprayRequired[] = [];
  if (!text(form.productRegistryRef)) missing.push('productRegistryRef');
  if (!text(form.productRateUnit) && !text(stored?.productRateUnit)) missing.push('productRateUnit');
  const area = num(form.treatedAreaHa);
  if (area === undefined || area <= 0) missing.push('treatedAreaHa');
  if (standing && standing.crops.length > 0 && !chosenCrop(form, standing)) missing.push('crop_id');
  // Emptied in the form: the body leaves it out and the stored value stays, so it is not missing.
  if (cue?.target && !text(form.target) && !text(stored?.target)) missing.push('target');
  if (cue?.hasOperator && !text(form.hasOperator) && !text(stored?.hasOperator)) missing.push('hasOperator');
  return missing;
}

/** A BBCH code 0-99, or null. */
export function bbch(raw: unknown): number | null {
  const s = text(raw);
  if (!/^\d{1,2}$/.test(s)) return null;
  return Number(s);
}

/** The completion body of a spraying: numbers as numbers, empty optional fields left out. */
export function prepareSprayingBody(
  form: Record<string, unknown>,
  standing: StandingCrops | null,
): { ok: true; body: Record<string, unknown> } | { ok: false; errorKey: string } {
  const body: Record<string, unknown> = { ...form };
  for (const k of ['startTime', 'phenologicalStage', 'treatedAreaHa', 'crop_id', 'target', 'machine', 'hasOperator', 'efficacy', 'notes']) delete body[k];
  if (!text(form.productRateUnit)) delete body.productRateUnit;  // the stored unit, if any, stays
  const area = num(form.treatedAreaHa);
  if (area !== undefined) body.treatedAreaHa = area;
  const target = text(form.target);
  if (target) body.target = target;  // matched by CUE against the MAPA agent name
  const machine = text(form.machine);
  if (machine) body.machine = machine;  // written as the official machine: [{ idmachine }]
  const operator = text(form.hasOperator);
  if (operator) body.hasOperator = operator;  // the CUE applicator reference, as listed
  for (const k of ['efficacy', 'notes']) if (text(form[k])) body[k] = text(form[k]);
  const stageRaw = text(form.phenologicalStage);
  if (stageRaw) {
    const stage = bbch(stageRaw);
    if (stage === null) return { ok: false, errorKey: 'sprayLegal.error.invalid_phenological_stage' };
    body.phenologicalStage = String(stage).padStart(2, '0');  // the stored form: two digits
  }
  const start = text(form.startTime);
  if (start) {
    if (!standing?.timeZone) return { ok: false, errorKey: 'sprayLegal.error.parcel_timezone_missing' };
    body.startTime = start;
  }
  const crop = chosenCrop(form, standing);
  if (crop) body.crop_id = crop;
  return { ok: true, body };
}

type Operation = { startedAt?: { value: { '@value': string } | string } };

function instant(raw: Operation['startedAt']): string | null {
  const v = raw?.value;
  const s = typeof v === 'string' ? v : v?.['@value'];
  return typeof s === 'string' && s ? s : null;
}

/**
 * The start time to propose: when the operation was started with the button, that moment as HH:MM
 * in the parcel zone; '' when there is no zone, no start, or the start fell on another day.
 */
export function proposedStartTime(op: Operation, timeZone: string | null, day: string): string {
  const at = instant(op.startedAt);
  if (!at || !timeZone) return '';
  const moment = new Date(at);
  if (Number.isNaN(moment.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(moment);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    if (`${get('year')}-${get('month')}-${get('day')}` !== day) return '';
    return `${get('hour')}:${get('minute')}`;
  } catch {
    return '';
  }
}

const KNOWN = new Set([
  'invalid_start_time', 'parcel_timezone_missing', 'parcel_timezone_invalid', 'crop_not_standing',
  'invalid_phenological_stage', 'crop_data_unavailable', 'invalid_operator', 'applicator_needs_master', 'invalid_unit',
  'invalid_efficacy', 'invalid_notes',
]);

/** i18n key for a spraying legal-field error code from the API, or null for any other. */
export function sprayErrorKey(code: unknown): string | null {
  return typeof code === 'string' && KNOWN.has(code) ? `sprayLegal.error.${code}` : null;
}
