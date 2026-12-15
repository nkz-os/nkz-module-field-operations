/** Recording a spraying that already happened (POST /operations/record): pure helpers for the form. */

import type { ParcelView } from './recordModel';
import { errorKey } from './recordModel';
import { cueRequired, type CueRequired, type SprayMasters } from './sprayMasters';
import { prepareSprayingBody, sprayErrorKey, sprayingMissing, type SprayRequired, type StandingCrops } from './sprayingForm';

/** Dose units the backend accepts for a spraying (record_types.SPRAY_UNITS). */
export const SPRAY_UNITS = ['L/ha', 'kg/ha', 'g/ha', 'mL/ha'] as const;

export interface SprayRecordForm {
  parcelId: string;
  date: string;
  productName: string;
  productRate: string;
  productRateUnit: string;
  productRegistryRef: string;
  target: string;
  treatedAreaHa: string;
  crop_id: string;
  startTime: string;
  phenologicalStage: string;
  /** Application equipment identifier (ROMA or other). */
  machine: string;
  /** Applicator reference from the CUE master. */
  hasOperator: string;
  efficacy: string;
  notes: string;
}

export const EMPTY_SPRAY_FORM: SprayRecordForm = {
  parcelId: '', date: '', productName: '', productRate: '', productRateUnit: '', productRegistryRef: '',
  target: '', treatedAreaHa: '', crop_id: '', startTime: '', phenologicalStage: '', machine: '', hasOperator: '',
  efficacy: '', notes: '',
};

/** Parcels the user can record a treatment on: the readable ones. */
export function sprayParcels(parcels: ParcelView[]): { id: string; name: string }[] {
  return parcels.filter((p) => p.readable).map((p) => ({ id: p.id, name: p.name ?? p.id }));
}

function positive(raw: string): boolean {
  const s = (raw ?? '').trim().replace(',', '.');
  const v = Number(s);
  return s !== '' && Number.isFinite(v) && v > 0;
}

/** Register fields still missing (registry number, dose unit, treated area, crop when one stands that day; with CUE,
 * pest and applicator). */
export function sprayRecordMissing(f: SprayRecordForm, standing: StandingCrops | null, cue?: CueRequired): SprayRequired[] {
  return sprayingMissing(f as unknown as Record<string, unknown>, standing, undefined, cue);
}

/**
 * The form can be sent: parcel, date, product and a positive dose, the register fields, and the
 * day's crops read (loading blocks; a read error lets it through and the backend decides).
 */
export function canRecordSpraying(f: SprayRecordForm, standing: { data: StandingCrops | null; loading: boolean },
  masters?: SprayMasters): boolean {
  if (!f.parcelId || !f.date || standing.loading || masters?.loading) return false;
  if (!f.productName.trim() || !positive(f.productRate)) return false;
  return sprayRecordMissing(f, standing.data, cueRequired(masters)).length === 0;
}

/** The POST /operations/record body of a spraying, or the i18n key of the first local error. */
export function buildSprayRecordBody(
  f: SprayRecordForm,
  standing: StandingCrops | null,
  clientId: string,
): { ok: true; body: Record<string, unknown> } | { ok: false; errorKey: string } {
  const spray: Record<string, unknown> = {
    productRegistryRef: f.productRegistryRef.trim(), treatedAreaHa: f.treatedAreaHa,
    crop_id: f.crop_id, startTime: f.startTime, phenologicalStage: f.phenologicalStage,
    machine: f.machine, hasOperator: f.hasOperator, efficacy: f.efficacy, notes: f.notes,
  };
  const prepared = prepareSprayingBody(spray, standing);
  if (!prepared.ok) return prepared;
  const body: Record<string, unknown> = {
    operation_type: 'spraying', parcel_id: f.parcelId, date: f.date, client_id: clientId,
    productName: f.productName.trim(), productRate: Number(f.productRate.trim().replace(',', '.')),
  };
  if (f.productRateUnit) body.productRateUnit = f.productRateUnit;
  if (f.target.trim()) body.target = f.target.trim();
  for (const [k, v] of Object.entries(prepared.body)) {
    if (v !== '' && v !== undefined && v !== null) body[k] = v;
  }
  return { ok: true, body };
}

const SPRAY_RECORD_ERRORS = new Set(['invalid_text', 'invalid_unit']);

/** i18n key of a backend refusal: the spraying codes first, then the record ones, else generic. */
export function sprayRecordErrorKey(code: string | undefined): string {
  if (code && SPRAY_RECORD_ERRORS.has(code)) return `recordSpray.error.${code}`;
  return sprayErrorKey(code) ?? errorKey(code);
}

/** 201 is a new record; 200 is the same record already stored under this client id (a retry). */
export function isRecorded(status: number): boolean {
  return status === 201 || status === 200;
}
