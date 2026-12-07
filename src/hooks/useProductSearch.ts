import { useEffect, useState } from 'react';
import { API_ORIGIN } from '../lib/apiOrigin';
import { productsFrom, searchParams, type CatalogProduct, type ProductSearchInput } from '../lib/productCatalog';

const API_BASE = `${API_ORIGIN}/api/field-operations`;
const DEBOUNCE_MS = 300;

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** One search; any failure (network, 404, 502, odd body) is an empty list: the field stays free text. */
export async function loadProducts(query: string, fetcher: Fetcher = fetch): Promise<CatalogProduct[]> {
  try {
    const resp = await fetcher(`${API_BASE}/cue/productos-autorizados?${query}`, { credentials: 'include' });
    return resp.ok ? productsFrom(await resp.json()) : [];
  } catch {
    return [];
  }
}

/** Catalogue products matching the typed text, debounced; a stale answer never replaces a newer one. */
export function useProductSearch(input: ProductSearchInput): CatalogProduct[] {
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const query = searchParams(input)?.toString() ?? '';

  useEffect(() => {
    if (!query) {
      setProducts([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const found = await loadProducts(query);
      if (!cancelled) setProducts(found);
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  return products;
}
