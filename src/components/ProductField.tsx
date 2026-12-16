import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from '@nekazari/sdk';
import type { UsedProduct } from '@nekazari/product-picker';
import { ProductPicker, useCatalogue, useCoverage } from '@nekazari/product-picker/react';
import { loadUsedProducts, productStore, type ProductFields } from '../lib/productCatalogue';

export interface ProductFieldProps {
  /** Id of the name input; the number's is `<id>-number`. */
  id: string;
  label: string;
  fields: ProductFields;
  /** Name and number together: two separate updates of the same form would lose one. */
  onChange: (fields: ProductFields) => void;
  /** The crop sprayed: its authorised products come first. */
  cropId?: string;
  /** What the product is for. Seed has no crop group and no used products: the sprayings' are not seed's. */
  use?: 'spraying' | 'seed';
  numberRequired?: boolean;
}

const NONE: UsedProduct[] = [];

function useUsedProducts(wanted: boolean): UsedProduct[] {
  const [used, setUsed] = useState<UsedProduct[]>(NONE);
  useEffect(() => {
    if (!wanted) return undefined;
    let current = true;
    loadUsedProducts()
      .then((products) => { if (current) setUsed(products); })
      // Only an order of preference: the same products are in the catalogue.
      .catch((err) => console.warn('[field-operations] used products not read', err));
    return () => { current = false; };
  }, [wanted]);
  return used;
}

/** A phytosanitary product and its registry number, chosen from the MAPA catalogue or typed. */
export function ProductField({ id, label, fields, onChange, cropId, use = 'spraying', numberRequired = false }: ProductFieldProps) {
  const { t } = useTranslation('field-operations');
  const catalogue = useCatalogue(productStore);
  const coverage = useCoverage(productStore, use === 'spraying' ? cropId : undefined);
  const used = useUsedProducts(use === 'spraying');
  const value = useMemo(
    () => ({ name: fields.productName, number: fields.productRegistryRef }), [fields.productName, fields.productRegistryRef]);
  return (
    <ProductPicker id={id} label={label} value={value} catalogue={catalogue} coverage={coverage} used={used} t={t}
      onRetry={() => void productStore.refresh()} required={{ number: numberRequired }}
      onChange={({ name, number }) => onChange({ productName: name, productRegistryRef: number })} />
  );
}
