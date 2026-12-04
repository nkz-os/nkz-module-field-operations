import { useEffect, useState } from 'react';
import { API_ORIGIN } from '../lib/apiOrigin';
import type { StandingCrops } from '../lib/sprayingForm';

const API_BASE = `${API_ORIGIN}/api/field-operations`;

export interface StandingCropsState {
  data: StandingCrops | null;
  loading: boolean;
  error: boolean;
}

/** Crops standing on a parcel on a day, and the parcel time zone; idle while parcelId or day is empty. */
export function useStandingCrops(parcelId: string | undefined, day: string): StandingCropsState {
  const [state, setState] = useState<StandingCropsState>({ data: null, loading: false, error: false });

  useEffect(() => {
    if (!parcelId || !day) {
      setState({ data: null, loading: false, error: false });
      return;
    }
    let cancelled = false;
    setState({ data: null, loading: true, error: false });  // never the previous day's crops
    (async () => {
      try {
        const params = new URLSearchParams({ date: day });
        const resp = await fetch(
          `${API_BASE}/parcels/${encodeURIComponent(parcelId)}/standing-crops?${params.toString()}`,
          { credentials: 'include' },
        );
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = (await resp.json()) as StandingCrops;
        if (!cancelled) setState({ data, loading: false, error: false });
      } catch {
        if (!cancelled) setState({ data: null, loading: false, error: true });
      }
    })();
    return () => { cancelled = true; };
  }, [parcelId, day]);

  return state;
}
