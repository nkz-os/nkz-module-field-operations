import React, { useEffect, useState } from 'react';
import { nextPestOptions, type PestOptions } from '../lib/pesticideVerdict';

const INPUT = 'mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base';
const LABEL = 'text-xs font-medium text-nkz-text-muted';

export interface PestFieldProps {
  id: string;
  label: string;
  value: string;
  /** The pests CUE's verdict lists for the product and crop being filled in. */
  pests: string[];
  /** Product and crop the list belongs to: a new pair drops the old list. */
  listKey: string;
  onChange: (value: string) => void;
}

/** Pest or agent of a spraying, suggesting the names the MAPA catalogue authorises; free text stays valid. */
export function PestField(p: PestFieldProps) {
  const listId = `${p.id}-list`;
  const [options, setOptions] = useState<PestOptions>({ key: p.listKey, pests: p.pests });
  const incoming = p.pests.join('\n');
  useEffect(() => {
    setOptions((prev) => nextPestOptions(prev, p.listKey, p.pests));
    // p.pests is compared by content (incoming), not by identity: each verdict is a new array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.listKey, incoming]);
  const hasList = options.pests.length > 0;
  return (
    <label className="block">
      <span className={LABEL}>{p.label}</span>
      <input id={p.id} type="text" value={p.value} list={hasList ? listId : undefined} autoComplete="off"
        onChange={(e) => p.onChange(e.target.value)} className={INPUT} />
      {hasList && (
        <datalist id={listId}>
          {options.pests.map((x) => <option key={x} value={x} />)}
        </datalist>
      )}
    </label>
  );
}
