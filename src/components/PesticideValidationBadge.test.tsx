import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import PesticideValidationBadge from './PesticideValidationBadge';
import type { PesticideValidationState } from '../lib/pesticideVerdict';

const t = (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k);
const badge = (v: PesticideValidationState) => renderToStaticMarkup(<PesticideValidationBadge validation={v} t={t} />);

describe('PesticideValidationBadge', () => {
  it('only a verdict of not valid is red, with its reasons', () => {
    const h = badge({ status: 'not_authorized', detail: '', motivos: [{ rule: 'dosis_legal' }], catalogueVersion: '2026-12-04' });
    expect(h).toContain('bg-nkz-danger-soft');
    expect(h).toContain('spraying.rule.dosis_legal');
    expect(h).toContain('spraying.catalogueSource:{&quot;date&quot;:&quot;2026-12-04&quot;}');
  });
  it('unverified shows its cause, in amber', () => {
    const h = badge({ status: 'unverified', detail: 'raw', causa: 'sin_dosis' });
    expect(h).toContain('bg-nkz-warning-soft');
    expect(h).toContain('spraying.cause.sin_dosis');
    expect(h).not.toContain('raw');
    expect(h).not.toContain('bg-nkz-danger-soft');
  });
  it('without a registry number it asks for it, neutral', () => {
    const h = badge({ status: 'needs_registry', detail: '' });
    expect(h).toContain('spraying.pesticideNeedsRegistry');
    expect(h).not.toContain('bg-nkz-danger-soft');
    expect(h).not.toContain('bg-nkz-warning-soft');
  });
  it('valid shows the safety interval still to keep', () => {
    const h = badge({ status: 'authorized', detail: '', interval: { days: 21, harvestFrom: '2026-12-26' } });
    expect(h).toContain('spraying.intervalPending');
    expect(badge({ status: 'authorized', detail: '' })).not.toContain('spraying.intervalPending');
  });
  it('valid is green, and idle renders nothing', () => {
    expect(badge({ status: 'authorized', detail: '' })).toContain('bg-nkz-success-soft');
    expect(badge({ status: 'idle', detail: '' })).toBe('');
  });
});
