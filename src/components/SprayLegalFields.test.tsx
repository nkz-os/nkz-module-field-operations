import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@nekazari/sdk', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  useAuth: () => ({ hasAnyRole: () => false }),
}));

import { SprayLegalFields } from './OperationDetail';
import type { StandingCropsState } from '../hooks/useStandingCrops';
import type { StandingCrop } from '../lib/sprayingForm';

const A: StandingCrop = { crop_id: 'urn:a', species: 'TRZAX', role: 'main_crop', name: 'Trigo' };
const B: StandingCrop = { crop_id: 'urn:b', species: 'VICSA', role: 'cover_crop', name: null };
const t = (k: string) => k;
const ready = (crops: StandingCrop[] = [A], timeZone: string | null = 'Europe/Madrid'): StandingCropsState =>
  ({ data: { date: '2026-11-10', timeZone, crops }, loading: false, error: false });
const view = (standing: StandingCropsState, form: Record<string, unknown> = {}, missing: string[] = []) =>
  renderToStaticMarkup(<SprayLegalFields operationType="spraying" form={form} onChange={() => {}} t={t}
    standing={standing} missing={missing as never} />);

describe('SprayLegalFields', () => {
  it('several standing crops: a required choice, roles named', () => {
    const h = view(ready([A, B]), {}, ['crop_id']);
    expect(h).toContain('id="spray-crop"');
    expect(h).toContain('VICSA (record.role.cover_crop)');
    expect(h).toContain('sprayLegal.crop *');
  });

  it('one standing crop is shown, not asked', () => {
    const h = view(ready([A]));
    expect(h).toContain('id="spray-crop-single"');
    expect(h).not.toContain('id="spray-crop"');
  });

  it('no standing crop sends the user to the CUE record', () => {
    expect(view(ready([]))).toContain('sprayLegal.noCrop');
  });

  it('a parcel without time zone disables the start time and says why', () => {
    const h = view(ready([A], null));
    expect(h).toMatch(/id="spray-start-time"[^>]*disabled=""/);
    expect(h).toContain('sprayLegal.noTimeZone');
  });

  it('with a zone the start time is editable and carries the value', () => {
    const h = view(ready([A]), { startTime: '08:41' });
    expect(h).toMatch(/id="spray-start-time"[^>]*value="08:41"/);
    expect(h).not.toMatch(/id="spray-start-time"[^>]*disabled=""/);
  });

  it('crops unreadable: a warning, no choice', () => {
    const h = view({ data: null, loading: false, error: true });
    expect(h).toContain('sprayLegal.cropUnavailable');
    expect(h).not.toContain('id="spray-crop"');
  });
});
