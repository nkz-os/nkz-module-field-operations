import React, { useState } from 'react';
import {
  optionValue, productInputChange, type CatalogProduct, type ProductFields,
} from '../lib/productCatalog';

const INPUT = 'mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base';
const LABEL = 'text-xs font-medium text-nkz-text-muted';

export interface ProductFieldProps {
  id: string;
  label: string;
  fields: ProductFields;
  /** Catalogue products matching the typed text (useProductSearch). */
  products: CatalogProduct[];
  /** Name and number together: two separate updates of the same form would lose one. */
  onChange: (fields: ProductFields) => void;
}

/** Product name suggesting the catalogue's authorised products; picking one also fills the registry number. */
export function ProductField(p: ProductFieldProps) {
  const listId = `${p.id}-list`;
  const hasList = p.products.length > 0;
  // The product whose number the picker filled, to clear that number when the name moves away from it.
  const [filled, setFilled] = useState<CatalogProduct | null>(null);
  return (
    <label className="block">
      <span className={LABEL}>{p.label}</span>
      <input id={p.id} type="text" value={p.fields.productName} list={hasList ? listId : undefined} autoComplete="off"
        onChange={(e) => {
          const next = productInputChange(e.target.value, p.products, p.fields, filled);
          setFilled(next.filled);
          p.onChange(next.fields);
        }}
        className={INPUT} />
      {hasList && (
        <datalist id={listId}>
          {p.products.map((x) => <option key={x.registry} value={optionValue(x)} />)}
        </datalist>
      )}
    </label>
  );
}
