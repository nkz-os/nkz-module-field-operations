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
const html = (type: string) => renderToStaticMarkup(<OperationDetail parcel="North field" operation={op(type)} onClose={() => {}} onSaved={() => {}} />);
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

  it('spraying: the dose unit is asked for, with none chosen unless the operation carries one', () => {
    const page = (over: Record<string, unknown>) => renderToStaticMarkup(
      <OperationDetail parcel="North field" operation={{ ...op('spraying'), ...over } as unknown as Operation} onClose={() => {}} onSaved={() => {}} />);
    const select = (h: string) => /<select id="spray-complete-unit".*?<\/select>/.exec(h)?.[0] ?? '';
    expect(select(page({}))).toContain('<option value="" selected="">');
    const stored = select(page({ productRateUnit: { value: 'kg/ha' } }));
    expect(stored).toContain('<option value="kg/ha" selected="">');
    expect(stored).not.toContain('value=""');
  });
});

describe('OperationDetail sowing completion', () => {
  it('asks whether the seed was treated; other types never do', () => {
    expect(html('sowing')).toContain('id="complete-seed-treated"');
    for (const type of ['spraying', 'tillage', 'harvesting']) expect(html(type)).not.toContain('seed.treated');
  });
  it('a completed sowing shows no treated-seed form', () => {
    const h = renderToStaticMarkup(<OperationDetail parcel="North field"
      operation={{ ...op('sowing'), status: { value: 'completed' } }} onClose={() => {}} onSaved={() => {}} />);
    expect(h).not.toContain('seed.treated');
  });
});

describe('OperationDetail of work started under guidance', () => {
  const page = (status: string) => renderToStaticMarkup(<OperationDetail parcel="North field"
    operation={{ ...op('spraying'), status: { value: status } }} onClose={() => {}} onSaved={() => {}} />);
  it.each(['in_progress', 'ended'])('%s: asks for the legal data and can be completed', (status) => {
    expect(page(status)).toContain('sprayLegal.treatedAreaHa');
    expect(button(page(status))).not.toBe('');
  });
  it('warns only while it is running', () => {
    expect(page('in_progress')).toContain('id="operation-in-progress"');
    expect(page('ended')).not.toContain('id="operation-in-progress"');
  });
});

describe('OperationDetail completed spraying', () => {
  const done = (over: Record<string, unknown> = {}): Operation => ({
    ...op('spraying'), status: { value: 'completed' }, workOrder: { value: 'REG-2026-12-04' },
    productName: { value: 'Producto A' }, productRegistryRef: { value: 'ES-00001' }, productRate: { value: 1.5 },
    productRateUnit: { value: 'L/ha' }, ...over,
  } as unknown as Operation);
  const page = (o: Operation) => renderToStaticMarkup(<OperationDetail parcel="North field" operation={o} onClose={() => {}} onSaved={() => {}} />);

  it('shows what was recorded, read-only, without the completion form', () => {
    const h = page(done());
    expect(h).toContain('id="spraying-summary"');
    expect(h).toContain('Producto A');
    expect(h).toContain('ES-00001');
    expect(h).toContain('1.5 L/ha');
    expect(h).not.toContain('sprayLegal.treatedAreaHa');
  });
  it('shows the equipment and that an applicator is recorded (its name comes from the CUE master)', () => {
    const h = page(done({ machine: { type: 'Property', value: { idmachine: 'ROMA-77' } },
      hasOperator: { type: 'Relationship', object: 'urn:nkz:cue:t1:aplicador:2' } }));
    expect(h).toContain('spraySummary.equipment');
    expect(h).toContain('ROMA-77');
    expect(h).toContain('spraySummary.applicatorRecorded');
    expect(h).not.toContain('urn:nkz:cue');  // the reference itself is never shown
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

describe('OperationDetail planned operation', () => {
  const planned = (type = 'spraying'): Operation => ({
    ...op(type), status: { value: 'planned' },
    plannedStartAt: { value: '2026-12-05T07:00:00Z' }, plannedEndAt: { value: '2026-12-05T11:30:00Z' },
  } as unknown as Operation);
  const page = (o: Operation) => renderToStaticMarkup(<OperationDetail parcel="North field" operation={o} onClose={() => {}} onSaved={() => {}} />);

  it('offers Start with the planned window, says what to do, and no completion form', () => {
    const h = page(planned());
    expect(h).toContain('id="operation-start-btn"');
    expect(h).toContain('planned.start');
    expect(h).toContain('id="operation-planned-window"');
    expect(h).toContain('planned.window');
    expect(h).toContain('planned.hint');
    expect(h).not.toContain('form.readOnly');
    expect(h).not.toContain('id="operation-complete-btn"');
    expect(h).not.toContain('sprayLegal.treatedAreaHa');
  });
  it('no planned date says so', () => {
    expect(page({ ...op('tillage'), status: { value: 'planned' } } as Operation)).toContain('planned.noDate');
  });
  it('once started it is the completion form of work in progress', async () => {
    const { asStarted } = await import('../lib/plannedOperation');
    const h = page(asStarted(planned() as unknown as Record<string, unknown>, '2026-12-04T19:05:00Z') as unknown as Operation);
    expect(h).toContain('id="operation-complete-btn"');
    expect(h).toContain('sprayLegal.treatedAreaHa');
    expect(h).not.toContain('id="operation-start-btn"');
  });
  it('no Start on work in progress or completed work', () => {
    expect(html('spraying')).not.toContain('id="operation-start-btn"');
    expect(page({ ...op('spraying'), status: { value: 'completed' } } as Operation)).not.toContain('id="operation-start-btn"');
  });
});
