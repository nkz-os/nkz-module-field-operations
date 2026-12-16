/**
 * Treated seed sown (pure helpers): products, seed lot and kilograms of a sowing.
 * The server records one use per product and registers it in CUE; a product without a registry
 * number is kept as free text and CUE shows it with a notice.
 */
import type { ProductFields } from './productCatalogue';

export interface TreatedSeedForm {
  treated: boolean;
  products: ProductFields[];
  batch: string;
  quantity: string;
}

export const EMPTY_PRODUCT: ProductFields = { productName: '', productRegistryRef: '' };
export const EMPTY_SEED: TreatedSeedForm = { treated: false, products: [EMPTY_PRODUCT], batch: '', quantity: '' };
export const MAX_PRODUCTS = 10;

function kilograms(raw: string): number | undefined {
  const t = raw.trim().replace(',', '.');
  if (!t) return undefined;
  const v = Number(t);
  return Number.isFinite(v) ? v : NaN;
}

/**
 * The treated-seed part can be sent: not treated, or a named product, the lot and kg above zero.
 * Lot and kg are required here (Orden APA/204/2023 annex II.3); the API stays tolerant and CUE warns.
 */
export function seedReady(f: TreatedSeedForm): boolean {
  if (!f.treated) return true;
  if (!f.products.some((p) => p.productName.trim()) || !f.batch.trim()) return false;
  const kg = kilograms(f.quantity);
  return kg !== undefined && kg > 0;
}

/** The products part only (POST /operations/{id}/treated-seed after completing a sowing). */
export function seedProducts(f: TreatedSeedForm): Record<string, unknown> {
  const { treatedSeed } = seedBody(f) as { treatedSeed?: unknown[] };
  return treatedSeed ? { treatedSeed } : {};
}

/** Lot and kg only (they go with the completion of a sowing). */
export function seedSowingAttrs(f: TreatedSeedForm): Record<string, unknown> {
  const { treatedSeed: _products, ...attrs } = seedBody(f);
  return attrs;
}

/** Body keys of a sowing with treated seed ({} when not treated). */
export function seedBody(f: TreatedSeedForm): Record<string, unknown> {
  if (!f.treated) return {};
  const treatedSeed = f.products
    .filter((p) => p.productName.trim())
    .map((p) => (p.productRegistryRef.trim()
      ? { name: p.productName.trim(), registryNumber: p.productRegistryRef.trim() }
      : { name: p.productName.trim() }));
  const body: Record<string, unknown> = { treatedSeed };
  if (f.batch.trim()) body.batch = f.batch.trim();
  const kg = kilograms(f.quantity);
  if (kg !== undefined && kg > 0) body.quantity = kg;
  return body;
}

export interface SeedUseOutcome {
  operation_id: string;
  registration?: { status: string };
}

export interface SeedOutcome {
  /** The request carried treated seed and the answer says nothing of it: a server that does not know it yet. */
  missing: boolean;
  /** Uses CUE did not confirm. */
  pending: number;
  /** Registry numbers kept with a notice: not in the MAPA catalogue loaded in CUE. */
  notInCatalogue: string[];
}

/** What the answer says of the uses; never a silent success when the server dropped them. */
export function seedOutcome(sent: Record<string, unknown>, answer: unknown): SeedOutcome {
  const none = { missing: false, pending: 0, notInCatalogue: [] };
  if (!Array.isArray(sent.treatedSeed) || sent.treatedSeed.length === 0) return none;
  const seed = (answer as { treatedSeed?: { uses?: unknown; notInCatalogue?: unknown } } | null)?.treatedSeed;
  if (!seed || !Array.isArray(seed.uses)) return { ...none, missing: true };
  const pending = (seed.uses as SeedUseOutcome[]).filter(
    (u) => u?.registration && u.registration.status !== 'registered').length;
  const notInCatalogue = Array.isArray(seed.notInCatalogue)
    ? seed.notInCatalogue.filter((n): n is string => typeof n === 'string') : [];
  return { missing: false, pending, notInCatalogue };
}

/** The notices of a saved treated seed, as i18n calls ([] when there is nothing to say). */
export function seedNotices(o: SeedOutcome): { key: string; options?: Record<string, unknown> }[] {
  const out: { key: string; options?: Record<string, unknown> }[] = [];
  if (o.notInCatalogue.length) out.push({ key: 'seed.notInCatalogue', options: { numbers: o.notInCatalogue.join(', ') } });
  if (o.pending) out.push({ key: 'seed.pendingRegistration', options: { count: o.pending } });
  return out;
}

const SEED_ERRORS = new Set([
  'catalogue_unavailable', 'treated_seed_not_saved', 'invalid_treated_seed', 'invalid_quantity',
  'client_id_required', 'sowing_id_unsupported', 'crop_data_unavailable',
]);

/** i18n key of a treated-seed error code, or null for any other. */
export function seedErrorKey(code: unknown): string | null {
  return typeof code === 'string' && SEED_ERRORS.has(code) ? `seed.error.${code}` : null;
}
