import React from 'react';
import { useTranslation } from '@nekazari/sdk';
import { useProductSearch } from '../hooks/useProductSearch';
import type { ProductFields } from '../lib/productCatalog';
import { EMPTY_PRODUCT, MAX_PRODUCTS, type TreatedSeedForm } from '../lib/treatedSeed';
import { ProductField } from './ProductField';

const INPUT = 'mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base';
const LABEL = 'text-xs font-medium text-nkz-text-muted';

function SeedProductRow({ id, index, fields, onChange, onRemove }: {
  id: string; index: number; fields: ProductFields; onChange: (f: ProductFields) => void; onRemove?: () => void;
}) {
  const { t } = useTranslation('field-operations');
  const products = useProductSearch({ query: fields.productName });
  return (
    <div className="rounded-md border border-nkz-border p-2 space-y-2">
      <ProductField id={`${id}-product-${index}`} label={t('seed.product')} fields={fields} products={products}
        onChange={onChange} />
      <label className="block">
        <span className={LABEL}>{t('seed.registryNumber')}</span>
        <input id={`${id}-registry-${index}`} type="text" value={fields.productRegistryRef}
          onChange={(e) => onChange({ ...fields, productRegistryRef: e.target.value })} className={INPUT} />
        {fields.productName.trim() && !fields.productRegistryRef.trim() && (
          <span className="text-xs text-nkz-text-muted">{t('seed.freeTextNotice')}</span>
        )}
      </label>
      {onRemove && (
        <button type="button" onClick={onRemove} className="text-xs text-nkz-text-muted hover:underline">
          {t('seed.removeProduct')}
        </button>
      )}
    </div>
  );
}

export interface TreatedSeedFieldsProps {
  id: string;
  value: TreatedSeedForm;
  onChange: (value: TreatedSeedForm) => void;
}

/** «Treated seed?» and, when yes, its products, the seed lot and the kilograms sown. */
export function TreatedSeedFields({ id, value, onChange }: TreatedSeedFieldsProps) {
  const { t } = useTranslation('field-operations');
  const setProduct = (i: number) => (f: ProductFields) =>
    onChange({ ...value, products: value.products.map((p, j) => (j === i ? f : p)) });
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm text-nkz-text-primary">
        <input id={`${id}-treated`} type="checkbox" checked={value.treated}
          onChange={(e) => onChange({ ...value, treated: e.target.checked })} />
        {t('seed.treated')}
      </label>
      {value.treated && (
        <div className="space-y-2">
          {value.products.map((p, i) => (
            <SeedProductRow key={i} id={id} index={i} fields={p} onChange={setProduct(i)}
              onRemove={value.products.length > 1
                ? () => onChange({ ...value, products: value.products.filter((_, j) => j !== i) })
                : undefined} />
          ))}
          {value.products.length < MAX_PRODUCTS && (
            <button id={`${id}-add-product`} type="button"
              onClick={() => onChange({ ...value, products: [...value.products, EMPTY_PRODUCT] })}
              className="text-xs text-nkz-accent-base hover:underline">
              {t('seed.addProduct')}
            </button>
          )}
          <label className="block">
            <span className={LABEL}>{t('seed.batch')}</span>
            <input id={`${id}-batch`} type="text" value={value.batch}
              onChange={(e) => onChange({ ...value, batch: e.target.value })} className={INPUT} />
          </label>
          <label className="block">
            <span className={LABEL}>{t('seed.quantity')}</span>
            <input id={`${id}-quantity`} type="text" inputMode="decimal" value={value.quantity}
              onChange={(e) => onChange({ ...value, quantity: e.target.value })} className={INPUT} />
          </label>
        </div>
      )}
    </div>
  );
}
