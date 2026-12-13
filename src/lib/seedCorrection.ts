/**
 * Correct the treated seed of a completed sowing (pure helpers): its lot, its kilograms and its products.
 * The server cancels the use of a product dropped (CUE withdraws its record), adds or puts back the others, rebuilds
 * the records from the new lot and kilograms, and the later sprayings of the crop so they name the corrected products.
 */
import { EMPTY_PRODUCT, EMPTY_SEED, seedReady, type TreatedSeedForm } from './treatedSeed';

export type SeedCorrectionTone = 'success' | 'warning' | 'error';

export interface SeedCorrectionOutcome {
  tone: SeedCorrectionTone;
  keys: { key: string; options?: Record<string, unknown> }[];
}

const ERRORS = [
  'reason_required', 'invalid_reason', 'record_in_submission', 'record_mismatch', 'cue_unavailable',
  'not_a_completed_sowing', 'use_not_correctable', 'catalogue_unavailable', 'invalid_treated_seed',
  'invalid_quantity', 'crop_data_unavailable', 'sowing_incomplete', 'sowing_id_unsupported',
];

export const seedReadUrl = (apiBase: string, id: string) =>
  `${apiBase}/api/field-operations/operations/${encodeURIComponent(id)}/treated-seed`;
export const seedCorrectionUrl = (apiBase: string, id: string) =>
  `${apiBase}/api/field-operations/operations/${encodeURIComponent(id)}/treated-seed-correction`;

/** The form as the sowing holds it now (GET .../treated-seed); null when the answer is not that shape. */
export function storedSeed(answer: unknown): TreatedSeedForm | null {
  const a = (answer && typeof answer === 'object' ? answer : null) as Record<string, unknown> | null;
  if (!a || !Array.isArray(a.treatedSeed)) return null;
  const products = a.treatedSeed
    .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
    .map((p) => ({ productName: typeof p.name === 'string' ? p.name : '',
      productRegistryRef: typeof p.registryNumber === 'string' ? p.registryNumber : '' }));
  return {
    ...EMPTY_SEED,
    treated: products.length > 0,
    products: products.length ? products : [EMPTY_PRODUCT],
    batch: typeof a.batch === 'string' ? a.batch : '',
    quantity: typeof a.quantity === 'number' ? String(a.quantity) : '',
  };
}

/**
 * The body of the correction, or the key of what is missing. Treated: the COMPLETE product list, the lot and the
 * kilograms (all required, as when sowing). Not treated: every product is dropped; the lot and kilograms stay, they
 * are the sowing's.
 */
export function seedCorrectionBody(form: TreatedSeedForm, reason: string): Record<string, unknown> | string {
  if (!reason.trim()) return 'seedCorrection.reasonRequired';
  if (!form.treated) return { reason: reason.trim(), treatedSeed: [] };
  if (!seedReady(form)) return 'seedCorrection.incomplete';
  const treatedSeed = form.products
    .filter((p) => p.productName.trim())
    .map((p) => (p.productRegistryRef.trim()
      ? { name: p.productName.trim(), registryNumber: p.productRegistryRef.trim() }
      : { name: p.productName.trim() }));
  return { reason: reason.trim(), treatedSeed, batch: form.batch.trim(),
    quantity: Number(form.quantity.trim().replace(',', '.')) };
}

type Step = { action?: unknown; cue?: unknown };

/** What the user is told after saving: what changed, and anything left to do (CUE refused, a retry, a spraying held). */
export function seedCorrectionOutcome(status: number, body: unknown): SeedCorrectionOutcome {
  if (status === 403) return { tone: 'error', keys: [{ key: 'seedCorrection.error.forbidden' }] };
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (status < 200 || status >= 300) {
    const detail = b.detail;
    const code = detail && typeof detail === 'object' ? (detail as Record<string, unknown>).code : undefined;
    return { tone: 'error', keys: [{ key: typeof code === 'string' && ERRORS.includes(code)
      ? `seedCorrection.error.${code}` : 'seedCorrection.error.generic' }] };
  }
  const uses = (Array.isArray(b.uses) ? b.uses : []) as Step[];
  const sprayings = (Array.isArray(b.sprayings) ? b.sprayings : []) as Step[];
  const changed = Array.isArray(b.changed) && b.changed.length > 0;
  // A repeat asks CUE again about every record and gets «unchanged» back: that is not a change.
  const acted = (st: Step) => st.cue !== 'unchanged' && !(st.cue === undefined && st.action === 'rebuilt');
  if (!changed && !uses.some(acted) && !sprayings.some(acted)) {
    return { tone: 'success', keys: [{ key: 'seedCorrection.done.nothingToDo' }] };
  }
  const keys: SeedCorrectionOutcome['keys'] = [{ key: 'seedCorrection.done.saved' }];
  const rebuilt = sprayings.filter((s) => s.cue === 'rebuilt').length;
  if (rebuilt) keys.push({ key: 'seedCorrection.done.sprayings', options: { count: rebuilt } });
  let tone: SeedCorrectionTone = 'success';
  const steps = [...uses, ...sprayings];
  if (steps.some((s) => s.cue === 'held')) {
    keys.push({ key: 'seedCorrection.done.held' });
    tone = 'warning';
  }
  if (steps.some((s) => s.cue === 'refused')) {
    keys.push({ key: 'seedCorrection.done.cueRefused' });
    tone = 'warning';
  }
  if (b.retry === true) {
    keys.push({ key: 'seedCorrection.done.retry' });
    tone = 'warning';
  }
  const unknown = Array.isArray(b.notInCatalogue) ? b.notInCatalogue.filter((n) => typeof n === 'string') : [];
  if (unknown.length) keys.push({ key: 'seed.notInCatalogue', options: { numbers: unknown.join(', ') } });
  return { tone, keys };
}
