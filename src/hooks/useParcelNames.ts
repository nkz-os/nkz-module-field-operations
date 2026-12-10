import { useCallback, useEffect, useRef, useState } from 'react';
import { API_ORIGIN } from '../lib/apiOrigin';
import { fetchParcelNames, PARCELS_LOADING, type ParcelNames } from '../lib/parcelName';

const API_BASE = `${API_ORIGIN}/api/field-operations`;

/** Parcel names, read once for the whole list; `reload` reads them again and keeps the known ones meanwhile. */
export function useParcelNames(): { parcels: ParcelNames; reload: () => void } {
  const [parcels, setParcels] = useState<ParcelNames>(PARCELS_LOADING);
  const latest = useRef(0);

  const reload = useCallback(() => {
    const turn = ++latest.current;
    void fetchParcelNames(API_BASE).then((read) => {
      if (turn !== latest.current) return;  // a later read owns the state
      // A failed read again keeps the names already known.
      setParcels((known) => (read.status === 'error' ? { status: 'error', names: known.names } : read));
    });
  }, []);

  useEffect(() => {
    reload();
    return () => { latest.current += 1; };
  }, [reload]);

  return { parcels, reload };
}
