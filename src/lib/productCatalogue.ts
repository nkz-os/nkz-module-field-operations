import { CatalogueStore, type UsedProduct } from '@nekazari/product-picker';
import { browserStorage } from '@nekazari/product-picker/react';
import { API_ORIGIN } from './apiOrigin';

const API_BASE = `${API_ORIGIN}/api/field-operations`;

export interface ProductFields {
  productName: string;
  productRegistryRef: string;
}

/** Any answer but a 2xx is a failure: the field says the catalogue could not be read, never «no products». */
async function read(path: string, params: Record<string, string>): Promise<unknown> {
  const resp = await fetch(`${API_BASE}${path}?${new URLSearchParams(params)}`, { credentials: 'include' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

/** The MAPA catalogue every form shares; public data, the same for all tenants. */
export const productStore = new CatalogueStore({
  catalogue: (version) => read('/cue/catalogo', version ? { version } : {}),
  coverage: (cropId) => read('/cue/catalogo/cobertura', { crop_id: cropId }),
}, browserStorage);

/** The spraying products the holding used lately. The tenant's own data: never kept on the device. */
export async function loadUsedProducts(): Promise<UsedProduct[]> {
  const body = await read('/recent-products', { kind: 'spraying', limit: '50' }) as { products?: unknown } | null;
  if (!Array.isArray(body?.products)) throw new Error('recent products: odd answer');
  return (body.products as { name?: unknown; registryRef?: unknown }[])
    .filter((p) => typeof p?.name === 'string' && p.name)
    .map((p) => ({ name: p.name as string, number: typeof p.registryRef === 'string' && p.registryRef ? p.registryRef : null }));
}
