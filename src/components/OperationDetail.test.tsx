import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@nekazari/sdk', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  useAuth: () => ({ hasAnyRole: () => false }),
}));

import OperationDetail from './OperationDetail';
import type { Operation } from './OperationCard';

const op = (type: string): Operation => ({
  id: 'urn:ngsi-ld:AgriParcelOperation:t1:x', operationType: { value: type }, status: { value: 'incomplete' },
  hasAgriParcel: { object: 'urn:ngsi-ld:AgriParcel:t1:p1' },
});
const html = (type: string) => renderToStaticMarkup(<OperationDetail operation={op(type)} onClose={() => {}} onSaved={() => {}} />);
const button = (h: string) => h.match(/<button[^>]*id="operation-complete-btn"[^>]*>/)?.[0] ?? '';

describe('OperationDetail completion form', () => {
  it.each(['tillage', 'fertilization', 'irrigation', 'sowing', 'harvesting'])('%s: no spraying fields, completion not held', (type) => {
    const h = html(type);
    expect(h).not.toContain('sprayLegal');
    expect(button(h)).not.toContain('disabled=""');
  });

  it('spraying: legal fields shown and completion held until the required fields are filled', () => {
    const h = html('spraying');
    expect(h).toContain('sprayLegal.treatedAreaHa');
    expect(button(h)).toContain('disabled=""');
  });
});
