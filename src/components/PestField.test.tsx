import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PestField } from './PestField';

const field = (pests: string[]) => renderToStaticMarkup(
  <PestField id="spray-record-target" label="Plaga o agente" value="Cara" pests={pests} listKey="ES-00001||crop"
    onChange={() => {}} />);

describe('PestField', () => {
  it('offers the pests the catalogue accepts, as MAPA names them', () => {
    const h = field(['Caracoles', 'Pulgones']);
    expect(h).toContain('list="spray-record-target-list"');
    expect(h).toContain('<datalist id="spray-record-target-list"><option value="Caracoles"></option>'
      + '<option value="Pulgones"></option></datalist>');
    expect(h).toContain('value="Cara"');
  });
  it('no datalist without suggestions: plain free text', () => {
    const h = field([]);
    expect(h).not.toContain('<datalist');
    expect(h).not.toContain('list=');
  });
});

describe('the spraying record form', () => {
  it('suggests the pests of the verdict in its pest field', async () => {
    const { SprayRecordView } = await import('./RecordSprayingModal');
    const { EMPTY_SPRAY_FORM } = await import('../lib/recordSpraying');
    const h = renderToStaticMarkup(<SprayRecordView loading={false} loadError={false} parcels={[{ id: 'urn:p', name: 'P' }]}
      form={{ ...EMPTY_SPRAY_FORM, productName: 'PRO' }} today="2026-12-08"
      standing={{ data: null, loading: false, error: false }}
      validation={{ status: 'unverified', detail: '', causa: 'sin_plaga', pests: ['Caracoles'] }} products={[]}
      saving={false} error={null} onChange={() => {}} onSubmit={() => {}} onClose={() => {}} onRetry={() => {}} />);
    expect(h).toContain('<datalist id="spray-record-target-list"><option value="Caracoles"></option></datalist>');
  });
});
