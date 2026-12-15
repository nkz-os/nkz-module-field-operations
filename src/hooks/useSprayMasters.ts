import { useCallback, useEffect, useState } from 'react';
import { API_ORIGIN } from '../lib/apiOrigin';
import { applicatorsFrom, equipmentFrom, type SprayMasters } from '../lib/sprayMasters';

// The CUE module's public API path, the one its own screens call with the user's session (gateway → CUE).
export const CUE_BASE = `${API_ORIGIN}/api/cue`;
const INSTALLED_URL = `${API_ORIGIN}/api/field-operations/cue/installed`;
// The form waits for these answers: past this they count as unreadable.
const TIMEOUT_MS = 10000;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

async function read(url: string, fetchFn: Fetch): Promise<unknown> {
  const resp = await fetchFn(url, { credentials: 'include', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

const list = (path: string, fetchFn: Fetch) => read(`${CUE_BASE}/${path}`, fetchFn);

/** Whether the tenant has CUE, as the platform says; null when unknown (no answer, or a backend without the route). */
async function loadInstalled(fetchFn: Fetch): Promise<boolean | null> {
  try {
    const said = ((await read(INSTALLED_URL, fetchFn)) as { installed?: unknown } | null)?.installed;
    return typeof said === 'boolean' ? said : null;
  } catch (exc) {
    console.warn('field-operations: CUE installation unknown', exc);
    return null;
  }
}

/**
 * The tenant's application equipment and applicators (CUE masters). Any failure is an error state, shown to the
 * user, never an empty list and never a hidden field: no status code is read as "CUE not installed" (`installed`
 * says that, from the platform's own list).
 */
export async function loadSprayMasters(fetchFn: Fetch = fetch): Promise<SprayMasters> {
  const installed = loadInstalled(fetchFn);
  try {
    const [equipment, applicators] = await Promise.all([list('equipos-roma', fetchFn), list('aplicadores-ropo', fetchFn)]);
    return { equipment: equipmentFrom(equipment), applicators: applicatorsFrom(applicators), loading: false, error: false,
      installed: await installed };
  } catch (exc) {
    console.warn('field-operations: CUE masters unavailable', exc);
    return { equipment: [], applicators: [], loading: false, error: true, installed: await installed };
  }
}

/** `active` false reads nothing (a form that is not shown). */
export function useSprayMasters(active = true): SprayMasters {
  const [state, setState] = useState<SprayMasters>({ equipment: [], applicators: [], loading: active, error: false, installed: null });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true }));
    void loadSprayMasters().then((next) => { if (!cancelled) setState(next); });
    return () => { cancelled = true; };
  }, [active, attempt]);
  return { ...state, reload };
}
