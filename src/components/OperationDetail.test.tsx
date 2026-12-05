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

describe('OperationDetail completed spraying', () => {
  const done = (over: Record<string, unknown> = {}): Operation => ({
    ...op('spraying'), status: { value: 'completed' }, workOrder: { value: 'REG-2026-12-04' },
    productName: { value: 'Producto A' }, productRegistryRef: { value: 'ES-00001' }, productRate: { value: 1.5 },
    productRateUnit: { value: 'L/ha' }, ...over,
  } as unknown as Operation);
  const page = (o: Operation) => renderToStaticMarkup(<OperationDetail operation={o} onClose={() => {}} onSaved={() => {}} />);

  it('shows what was recorded, read-only, without the completion form', () => {
    const h = page(done());
    expect(h).toContain('id="spraying-summary"');
    expect(h).toContain('Producto A');
    expect(h).toContain('ES-00001');
    expect(h).toContain('1.5 L/ha');
    expect(h).not.toContain('sprayLegal.treatedAreaHa');
  });
  it('no summary for a planned spraying or another type', () => {
    expect(page(done({ status: { value: 'planned' } }))).not.toContain('id="spraying-summary"');
    expect(page({ ...done(), operationType: { value: 'tillage' } } as Operation)).not.toContain('id="spraying-summary"');
  });
});

describe('storedDay', () => {
  it("a record's own day, else the local day it ended", async () => {
    const { storedDay } = await import('./OperationDetail');
    expect(storedDay({ ...op('spraying'), workOrder: { value: 'REG-2026-11-30' },
      endedAt: { value: '2026-11-30T12:00:00Z' }, startedAt: { value: '2026-12-01T09:00:00Z' } } as Operation)).toBe('2026-11-30');
    expect(storedDay({ ...op('spraying'), workOrder: { value: 'REG-2025-03-02' } })).toBe('2025-03-02');
    expect(storedDay({ ...op('spraying'), workOrder: { value: 'WO-1' },
      endedAt: { value: '2026-06-01T10:00:00Z' } })).toBe('2026-06-01');
  });
});
