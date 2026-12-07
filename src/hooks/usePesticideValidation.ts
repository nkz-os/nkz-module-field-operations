import { API_ORIGIN } from '../lib/apiOrigin';
import { useEffect, useState } from 'react';
import { checkParams, stateOf, type PesticideCheckInput, type PesticideValidationState } from '../lib/pesticideVerdict';

export type { PesticideValidationState, PesticideValidationStatus } from '../lib/pesticideVerdict';

const API_BASE = `${API_ORIGIN}/api/field-operations`;
const DEBOUNCE_MS = 400;

/** CUE's verdict for the spraying being filled in (informative: it never blocks saving). */
export function usePesticideValidation(input: PesticideCheckInput): PesticideValidationState {
  const [state, setState] = useState<PesticideValidationState>({ status: 'idle', detail: '' });
  const query = checkParams(input)?.toString() ?? '';

  useEffect(() => {
    if (!query) {
      setState({ status: 'idle', detail: '' });
      return;
    }
    let cancelled = false;
    setState((prev) => ({ ...prev, status: 'loading' }));
    const timer = window.setTimeout(async () => {
      try {
        const resp = await fetch(`${API_BASE}/validate-pesticide?${query}`, { credentials: 'include' });
        const body = resp.ok ? await resp.json() : null;
        if (!cancelled) setState(stateOf(body));
      } catch {
        if (!cancelled) setState(stateOf(null));
      }
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  return state;
}
