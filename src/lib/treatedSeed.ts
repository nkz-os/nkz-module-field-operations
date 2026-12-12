/**
 * Treated seed sown (pure helpers): products, seed lot and kilograms of a sowing.
 * The server records one use per product and registers it in CUE; a product without a registry
 * number is kept as free text and CUE shows it with a notice.
 */
import type { ProductFields } from './productCatalog';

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

/** The treated-seed part can be sent: not treated, or at least one named product and kg empty or positive. */
export function seedReady(f: TreatedSeedForm): boolean {
  if (!f.treated) return true;
  if (!f.products.some((p) => p.productName.trim())) return false;
  const kg = kilograms(f.quantity);
  return kg === undefined || kg > 0;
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

/**
 * What the answer says of the uses: `missing` when the request carried treated seed and the answer has no
 * `treatedSeed` (a server that does not know them yet dropped them: never a silent success); `pending` counts
 * the uses CUE did not confirm.
 */
export function seedOutcome(sent: Record<string, unknown>, answer: unknown): { missing: boolean; pending: number } {
  if (!Array.isArray(sent.treatedSeed) || sent.treatedSeed.length === 0) return { missing: false, pending: 0 };
  const uses = (answer as { treatedSeed?: unknown } | null)?.treatedSeed;
  if (!Array.isArray(uses)) return { missing: true, pending: 0 };
  const pending = (uses as SeedUseOutcome[]).filter(
    (u) => u?.registration && u.registration.status !== 'registered').length;
  return { missing: false, pending };
}

const SEED_ERRORS = new Set([
  'registry_number_unknown', 'catalogue_unavailable', 'treated_seed_not_saved', 'invalid_treated_seed',
  'invalid_quantity', 'client_id_required',
]);

/** i18n key of a treated-seed error code, or null for any other. */
export function seedErrorKey(code: unknown): string | null {
  return typeof code === 'string' && SEED_ERRORS.has(code) ? `seed.error.${code}` : null;
}
