/** Picking a phytosanitary product from CUE's MAPA catalogue (suggestions only: free text stays valid). */

export const MIN_QUERY = 2;
export const SEARCH_LIMIT = 20;

export interface CatalogProduct {
  name: string;
  registry: string;
  substance: string;
}

export interface ProductSearchInput {
  query: string;
  /** The crop chosen for the treatment; without it every authorised product is searched. */
  cropId?: string;
}

/** Query string for /cue/productos-autorizados, or null while there is not enough to search. */
export function searchParams(input: ProductSearchInput): URLSearchParams | null {
  const q = input.query.trim();
  if (q.length < MIN_QUERY) return null;
  const params = new URLSearchParams({ q, limit: String(SEARCH_LIMIT) });
  const crop = input.cropId?.trim();
  if (crop) params.set('crop_id', crop);
  return params;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Products of CUE's list answer; rows without a name or a number are dropped, repeats kept once.
 * At most SEARCH_LIMIT: a backend that ignores `limit` (deployed before this) answers the whole catalogue.
 */
export function productsFrom(body: unknown): CatalogProduct[] {
  if (!Array.isArray(body)) return [];
  const seen = new Set<string>();
  const out: CatalogProduct[] = [];
  for (const row of body) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const name = str(r.nombre_comercial);
    const registry = str(r.numero_registro);
    if (!name || !registry || seen.has(registry)) continue;
    seen.add(registry);
    out.push({ name, registry, substance: str(r.ingrediente_activo) });
    if (out.length === SEARCH_LIMIT) break;
  }
  return out;
}

/**
 * The datalist value of a product: «NAME · NUMBER», then the active substance when known.
 * Browsers show only options whose text contains what was typed; the server also matches the
 * substance and the number, so both must be in the value or those rows would stay hidden.
 */
export function optionValue(p: CatalogProduct): string {
  return p.substance ? `${p.name} · ${p.registry} · ${p.substance}` : `${p.name} · ${p.registry}`;
}

/** The product whose option the input now holds exactly, or null (typed text). */
export function pickedOption(value: string, products: CatalogProduct[]): CatalogProduct | null {
  return products.find((p) => optionValue(p) === value) ?? null;
}

export interface ProductFields {
  productName: string;
  productRegistryRef: string;
}

/**
 * The name and number after the product input changes.
 * - An exact option fills both.
 * - Typed text changes only the name; a number the picker filled is cleared once the name no longer
 *   matches it (it would judge another product), a number typed by hand is never touched.
 */
export function productInputChange(
  value: string, products: CatalogProduct[], current: ProductFields, filled: CatalogProduct | null,
): { fields: ProductFields; filled: CatalogProduct | null } {
  const picked = pickedOption(value, products);
  if (picked) return { fields: { productName: picked.name, productRegistryRef: picked.registry }, filled: picked };
  const stale = filled !== null && current.productRegistryRef === filled.registry && value !== filled.name;
  if (stale) return { fields: { productName: value, productRegistryRef: '' }, filled: null };
  return { fields: { productName: value, productRegistryRef: current.productRegistryRef }, filled };
}
