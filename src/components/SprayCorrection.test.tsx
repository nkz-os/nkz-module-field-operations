import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../hooks/useSprayMasters', () => ({
  useSprayMasters: () => ({ equipment: [], applicators: [], loading: false, error: false }),
}));
import { SprayCorrection } from './SprayCorrection';

describe('SprayCorrection', () => {
  it('starts closed: only the button to correct', () => {
    const h = renderToStaticMarkup(
      <SprayCorrection operation={{ id: 'o1', machine: { value: { idmachine: 'ROMA-1' } } }}
        apiBase="https://api.example/api/field-operations" t={(k) => k} onSaved={() => {}} />);
    expect(h).toContain('id="spray-correction-open"');
    expect(h).toContain('sprayCorrection.open');
    expect(h).not.toContain('spray-correction-reason');
  });
});
