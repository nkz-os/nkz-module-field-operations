import { useEffect, useState } from 'react';
import { API_ORIGIN } from '../lib/apiOrigin';
import { applicatorsFrom, equipmentFrom, type SprayMasters } from '../lib/sprayMasters';

// The CUE module's own masters, read with the user's session as the CUE screens do.
const CUE_BASE = `${API_ORIGIN}/api/modules/cue`;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

class NoRoute extends Error {}

async function list(path: string, fetchFn: Fetch): Promise<unknown> {
  const resp = await fetchFn(`${CUE_BASE}/${path}`, { credentials: 'include' });
  if (resp.status === 404) throw new NoRoute(path);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

/**
 * The tenant's application equipment and applicators (CUE masters). A failure is an error state, never an empty
 * list; without CUE (404) the fields are not offered.
 */
export async function loadSprayMasters(fetchFn: Fetch = fetch): Promise<SprayMasters> {
  try {
    const [equipment, applicators] = await Promise.all([list('equipos-roma', fetchFn), list('aplicadores-ropo', fetchFn)]);
    return { equipment: equipmentFrom(equipment), applicators: applicatorsFrom(applicators), loading: false, error: false,
      available: true };
  } catch (exc) {
    return { equipment: [], applicators: [], loading: false, error: !(exc instanceof NoRoute), available: !(exc instanceof NoRoute) };
  }
}

export function useSprayMasters(): SprayMasters {
  const [state, setState] = useState<SprayMasters>({ equipment: [], applicators: [], loading: true, error: false, available: false });
  useEffect(() => {
    let cancelled = false;
    void loadSprayMasters().then((next) => { if (!cancelled) setState(next); });
    return () => { cancelled = true; };
  }, []);
  return state;
}
