import { describe, expect, it } from 'vitest';
import { loadStandingCrops } from './useStandingCrops';
import { prepareSprayingBody, sprayingMissing } from '../lib/sprayingForm';

const answer = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('loadStandingCrops', () => {
  it('reads the crops of the day and the zone', async () => {
    const data = { date: '2026-11-10', timeZone: 'Europe/Madrid', crops: [] };
    expect(await loadStandingCrops('urn:p', '2026-11-10', answer(200, data))).toEqual({ data, loading: false, error: false });
  });

  it('a backend without the route (404), a failure or an odd answer is an error state', async () => {
    const down = async () => { throw new Error('network'); };
    for (const f of [answer(404, { detail: 'Not Found' }), answer(503, {}), answer(200, { detail: 'x' }), down]) {
      expect(await loadStandingCrops('urn:p', '2026-11-10', f)).toEqual({ data: null, loading: false, error: true });
    }
  });

  it('in that state the form asks no crop and sends no start time or crop: only fields an older backend already stored', async () => {
    const standing = (await loadStandingCrops('urn:p', '2026-11-10', answer(404, {}))).data;
    const form = { productName: 'X', productRate: 2, productRateUnit: 'L/ha', productRegistryRef: 'ES-00001', treatedAreaHa: '2,5',
      phenologicalStage: '7', crop_id: 'urn:stale' };
    expect(sprayingMissing(form, standing)).toEqual([]);
    expect(prepareSprayingBody(form, standing)).toEqual({ ok: true, body: {
      productName: 'X', productRate: 2, productRateUnit: 'L/ha', productRegistryRef: 'ES-00001', treatedAreaHa: 2.5, phenologicalStage: '07' } });
  });
});
