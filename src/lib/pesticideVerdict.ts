/** The spraying pre-check: what the badge asks the backend and how it reads CUE's verdict (pure helpers). */

import { storedMachine, storedOperator } from './sprayMasters';

export type PesticideValidationStatus =
  | 'idle'
  | 'loading'
  | 'authorized'
  | 'not_authorized'
  | 'unverified'
  | 'needs_registry'
  | 'skipped';

export interface VerdictReason {
  rule: string;
  [k: string]: unknown;
}

export interface PesticideValidationState {
  status: PesticideValidationStatus;
  detail: string;
  cropEppo?: string;
  causa?: string | null;
  motivos?: VerdictReason[];
  catalogueVersion?: string | null;
  /** The safety interval still to keep when no harvest is known yet (CUE aviso plazo_seguridad_pendiente). */
  interval?: { days: number; harvestFrom: string } | null;
  /** The pest or agent names CUE accepts for this product and crop (aviso plagas_cultivo), when it lists them. */
  pests?: string[];
}

/** What the record will carry: the same inputs CUE judges later. */
export interface PesticideCheckInput {
  parcelId?: string;
  productName: string;
  registryRef: string;
  cropId?: string;
  date?: string;
  dose?: string | number | null;
  unit?: string;
  target?: string;
  /** False while the inputs are still loading (e.g. the crops of the day): nothing is asked yet. */
  ready?: boolean;
}

const STATUSES: PesticideValidationStatus[] = ['authorized', 'not_authorized', 'unverified', 'needs_registry', 'skipped'];

/** Causes of an unverified verdict the badge names; any other reads as the generic one. */
export const KNOWN_CAUSES = [
  'catalogo_vacio', 'catalogo_posterior', 'registro_no_encontrado', 'periodo_gracia_uso', 'fecha_limite_venta_ausente',
  'producto_suspendido', 'estado_desconocido', 'usos_no_cargados', 'cultivo_no_mapeado', 'cultivo_ambiguo', 'sin_plaga',
  'plaga_no_mapeada', 'sin_dosis', 'unidad_no_comparable', 'dosis_maxima_desconocida', 'uso_ambiguo',
  'plazo_no_interpretable', 'catalogue_unavailable', 'crop_unavailable',
] as const;
const KNOWN_RULES = ['producto_autorizado', 'producto_autorizado_cultivo', 'dosis_legal', 'plazo_seguridad'];

function text(v: unknown): string {
  return v === undefined || v === null ? '' : String(v).trim();
}

/** Query string of the pre-check, or null when there is nothing to ask yet (no parcel or no product). */
export function checkParams(input: PesticideCheckInput): URLSearchParams | null {
  const parcel = text(input.parcelId);
  const product = text(input.productName);
  const registry = text(input.registryRef);
  if (input.ready === false || !parcel || (!product && !registry)) return null;
  const params = new URLSearchParams({ parcel_id: parcel, product_name: product, registry_ref: registry });
  const optional: [string, unknown][] = [
    ['crop_id', input.cropId], ['date', input.date], ['dose', input.dose], ['unit', input.unit], ['target', input.target],
  ];
  for (const [k, v] of optional) if (text(v)) params.set(k, text(v));
  // The record stores the dose with a decimal point (recordSpraying.buildSprayRecordBody).
  if (params.has('dose')) params.set('dose', params.get('dose')!.replace(',', '.'));
  return params;
}

/** The badge state of a backend answer; anything unexpected is "could not verify", never red. */
export function stateOf(body: unknown): PesticideValidationState {
  const b = (body ?? {}) as Record<string, unknown>;
  const status = STATUSES.includes(b.status as PesticideValidationStatus)
    ? (b.status as PesticideValidationStatus) : 'unverified';
  return {
    status,
    detail: typeof b.detail === 'string' ? b.detail : '',
    cropEppo: typeof b.crop_eppo === 'string' ? b.crop_eppo : undefined,
    causa: typeof b.causa === 'string' ? b.causa : status === 'unverified' ? 'catalogue_unavailable' : null,
    motivos: Array.isArray(b.motivos) ? (b.motivos as VerdictReason[]).filter((m) => m && typeof m.rule === 'string') : [],
    catalogueVersion: typeof b.version_catalogo === 'string' ? b.version_catalogo : null,
    interval: intervalOf(b.avisos),
    pests: pestsOf(b.avisos),
  };
}

function pestsOf(avisos: unknown): string[] {
  if (!Array.isArray(avisos)) return [];
  const a = avisos.find((x) => x && (x as Record<string, unknown>).rule === 'plagas_cultivo') as
    Record<string, unknown> | undefined;
  if (!a || !Array.isArray(a.valores)) return [];
  return a.valores.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean);
}

export interface PestOptions {
  /** The product and crop the list belongs to. */
  key: string;
  pests: string[];
}

/**
 * The pests the field offers. CUE lists them only while the pest is missing or unknown, so the last list is
 * kept while the product and crop stay the same (a matched pest still shows its alternatives); it is dropped
 * as soon as they change.
 */
export function nextPestOptions(prev: PestOptions, key: string, incoming: string[]): PestOptions {
  if (incoming.length > 0) return { key, pests: incoming };
  return prev.key === key ? prev : { key, pests: [] };
}

function intervalOf(avisos: unknown): { days: number; harvestFrom: string } | null {
  if (!Array.isArray(avisos)) return null;
  const a = avisos.find((x) => x && (x as Record<string, unknown>).rule === 'plazo_seguridad_pendiente') as
    Record<string, unknown> | undefined;
  if (!a || typeof a.plazo_dias !== 'number' || typeof a.cosecha_no_antes_de !== 'string') return null;
  return { days: a.plazo_dias, harvestFrom: a.cosecha_no_antes_de };
}

/** Plain value of a stored NGSI-LD attribute (normalized or keyValues). */
function plain(node: unknown): string {
  const v = node && typeof node === 'object' && 'value' in (node as object) ? (node as { value: unknown }).value : node;
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}

/** What the completion form does not edit but the record carries: the values stored on the operation. */
export function storedSprayInputs(op: Record<string, unknown>): Record<'productName' | 'productRegistryRef' |
  'productRate' | 'productRateUnit' | 'target' | 'hasOperator' | 'machine', string> {
  return {
    productName: plain(op.productName), productRegistryRef: plain(op.productRegistryRef),
    productRate: plain(op.productRate), productRateUnit: plain(op.productRateUnit), target: plain(op.target),
    hasOperator: storedOperator(op.hasOperator), machine: storedMachine(op.machine),
  };
}

/**
 * The product a spraying already names, to open its form on it ({} when it names none): shown and corrected as one,
 * never a name typed here with the number stored for another product.
 */
export function storedProduct(op: Record<string, unknown>): Record<string, unknown> {
  if (plain(op.operationType) !== 'spraying') return {};
  const { productName, productRegistryRef } = storedSprayInputs(op);
  return productName || productRegistryRef ? { productName, productRegistryRef } : {};
}

export function causeKey(cause: string | null | undefined): string {
  return (KNOWN_CAUSES as readonly string[]).includes(cause ?? '') ? `spraying.cause.${cause}` : 'spraying.cause.other';
}

export function ruleKey(rule: string): string {
  return KNOWN_RULES.includes(rule) ? `spraying.rule.${rule}` : 'spraying.rule.other';
}
