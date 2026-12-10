import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@nekazari/sdk', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  useAuth: () => ({ hasAnyRole: () => false }),
}));
// The verdict CUE gives for a spraying without a pest: it lists the ones it accepts.
vi.mock('../hooks/usePesticideValidation', () => ({
  usePesticideValidation: () => ({ status: 'unverified', detail: '', causa: 'sin_plaga', pests: ['Caracoles', 'Pulgones'] }),
}));

import OperationDetail from './OperationDetail';
import type { Operation } from './OperationCard';

const spraying: Operation = {
  id: 'urn:ngsi-ld:AgriParcelOperation:t1:x', operationType: { value: 'spraying' }, status: { value: 'incomplete' },
  hasAgriParcel: { object: 'urn:ngsi-ld:AgriParcel:t1:p1' },
};

describe('OperationDetail spraying completion', () => {
  it('asks for the pest, suggesting the ones the verdict lists', () => {
    const h = renderToStaticMarkup(<OperationDetail parcel="North field" operation={spraying} onClose={() => {}} onSaved={() => {}} />);
    expect(h).toContain('fields.target');
    expect(h).toContain('<datalist id="spray-complete-target-list"><option value="Caracoles"></option>'
      + '<option value="Pulgones"></option></datalist>');
  });
});
