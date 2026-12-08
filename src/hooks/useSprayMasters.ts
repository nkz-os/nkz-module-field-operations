import { useEffect, useState } from 'react';
import { API_ORIGIN } from '../lib/apiOrigin';
import { applicatorsFrom, equipmentFrom, type SprayMasters } from '../lib/sprayMasters';

// The CUE module's public API path, the one its own screens call with the user's session (gateway → CUE).
export const CUE_BASE = `${API_ORIGIN}/api/cue`;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

async function list(path: string, fetchFn: Fetch): Promise<unknown> {
  const resp = await fetchFn(`${CUE_BASE}/${path}`, { credentials: 'include' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

/**
 * The tenant's application equipment and applicators (CUE masters). Any failure is an error state, shown to the
 * user, never an empty list and never a hidden field: no status code is read as "CUE not installed".
 */
export async function loadSprayMasters(fetchFn: Fetch = fetch): Promise<SprayMasters> {
  try {
    const [equipment, applicators] = await Promise.all([list('equipos-roma', fetchFn), list('aplicadores-ropo', fetchFn)]);
    return { equipment: equipmentFrom(equipment), applicators: applicatorsFrom(applicators), loading: false, error: false };
  } catch (exc) {
    console.warn('field-operations: CUE masters unavailable', exc);
    return { equipment: [], applicators: [], loading: false, error: true };
  }
}

export function useSprayMasters(): SprayMasters {
  const [state, setState] = useState<SprayMasters>({ equipment: [], applicators: [], loading: true, error: false });
  useEffect(() => {
    let cancelled = false;
    void loadSprayMasters().then((next) => { if (!cancelled) setState(next); });
    return () => { cancelled = true; };
  }, []);
  return state;
}
