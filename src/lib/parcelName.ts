import type { Operation } from '../components/OperationCard';
import type { ParcelView } from './recordModel';

type T = (key: string, opts?: Record<string, unknown>) => string;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The tenant's parcels by id; the name is null when a parcel has none. */
export interface ParcelNames {
  status: 'loading' | 'ready' | 'error';
  names: ReadonlyMap<string, string | null>;
}

export const PARCELS_LOADING: ParcelNames = { status: 'loading', names: new Map() };

/** Every parcel of the tenant, also those the recording forms cannot use. */
export async function fetchParcelNames(apiBase: string, fetchFn: Fetch = fetch): Promise<ParcelNames> {
  try {
    const resp = await fetchFn(`${apiBase}/parcels`, { credentials: 'include' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const { parcels } = (await resp.json()) as { parcels: Pick<ParcelView, 'id' | 'name'>[] };
    if (!Array.isArray(parcels)) throw new Error('unexpected answer');
    return { status: 'ready', names: new Map(parcels.map((p) => [p.id, p.name?.trim() || null])) };
  } catch (e) {
    console.warn('[field-operations] parcel names unavailable', e);
    return { status: 'error', names: new Map() };
  }
}

/** Parcels an operation points at: one id, or a list of ids or of Relationships. */
function parcelIds(op: Operation): string[] {
  const link: unknown = op.hasAgriParcel?.object;
  return (Array.isArray(link) ? link : [link])
    .map((x) => (x && typeof x === 'object' ? (x as { object?: unknown }).object : x))
    .filter((x): x is string => typeof x === 'string' && x !== '');
}

/** What to show as an operation's parcel; never empty: a name that cannot be read says so. */
export function parcelLabel(op: Operation, parcels: ParcelNames, t: T): string {
  const ids = parcelIds(op);
  if (ids.length === 0) return t('parcel.none');
  return ids.map((id) => {
    const name = parcels.names.get(id);
    if (name) return name;
    if (parcels.status === 'loading') return t('parcel.loading');
    const short = id.split(':').pop();
    return parcels.status === 'error'
      ? t('parcel.unavailable', { id: short })
      : t(parcels.names.has(id) ? 'parcel.unnamed' : 'parcel.unknown', { id: short });
  }).join(', ');
}
