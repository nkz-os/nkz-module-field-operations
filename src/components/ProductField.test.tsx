import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductField } from './ProductField';
import type { CatalogProduct } from '../lib/productCatalog';

const A: CatalogProduct = { name: 'PRODUCTO A', registry: 'ES-00001', substance: 'glifosato 36%' };

const field = (products: CatalogProduct[]) => renderToStaticMarkup(
  <ProductField id="spray-record-product" label="Producto" products={products}
    fields={{ productName: 'PRO', productRegistryRef: '' }} onChange={() => {}} />);

describe('ProductField', () => {
  it('offers «NAME · NUMBER · SUBSTANCE» options, so a search by substance or number stays visible', () => {
    const h = field([A]);
    expect(h).toContain('list="spray-record-product-list"');
    expect(h).toContain('<datalist id="spray-record-product-list"><option value="PRODUCTO A · ES-00001 · glifosato 36%"></option></datalist>');
    expect(h).toContain('value="PRO"');
  });
  it('no datalist without suggestions: plain free text', () => {
    const h = field([]);
    expect(h).not.toContain('<datalist');
    expect(h).not.toContain('list=');
  });
});

describe('the spraying record form', () => {
  it('uses the catalogue picker for the product name', async () => {
    const { SprayRecordView } = await import('./RecordSprayingModal');
    const { EMPTY_SPRAY_FORM } = await import('../lib/recordSpraying');
    const h = renderToStaticMarkup(<SprayRecordView loading={false} loadError={false} parcels={[{ id: 'urn:p', name: 'P' }]}
      form={{ ...EMPTY_SPRAY_FORM, productName: 'PRO' }} today="2026-12-07"
      standing={{ data: null, loading: false, error: false }} validation={{ status: 'idle', detail: '' }} products={[A]}
      saving={false} error={null} onChange={() => {}} onSubmit={() => {}} onClose={() => {}} onRetry={() => {}} />);
    expect(h).toContain('<option value="PRODUCTO A · ES-00001 · glifosato 36%"></option>');
  });
});
