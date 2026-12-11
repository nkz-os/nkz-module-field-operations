import { describe, expect, it } from 'vitest';
import { clockTime, sprayingSummary } from './sprayingSummary';

const stored = {
  id: 'urn:ngsi-ld:AgriParcelOperation:acme:x', operationType: { value: 'spraying' }, status: { value: 'completed' },
  productName: { value: 'Producto A' }, productRegistryRef: { value: 'ES-00001' }, productRate: { value: 1.5 },
  productRateUnit: { value: 'kg/ha' }, treatedAreaHa: { value: 2.5 }, target: { value: 'Oidio' },
  phenologicalStage: { value: '07' }, hasAgriCrop: { object: 'urn:ngsi-ld:AgriCrop:acme:c1' },
  startedAt: { value: { '@type': 'DateTime', '@value': '2026-12-04T08:30:00Z' } }, timeSource: { value: 'user' },
};

describe('sprayingSummary', () => {
  it('reads the register fields of a stored spraying', () => {
    expect(sprayingSummary(stored, 'Europe/Madrid')).toEqual({
      product: 'Producto A', registry: 'ES-00001', dose: '1.5 kg/ha', treatedAreaHa: '2.5 ha', target: 'Oidio',
      startTime: '09:30', bbch: '07', cropId: 'urn:ngsi-ld:AgriCrop:acme:c1', equipment: null, operatorRef: null,
      efficacy: null, notes: null,
    });
  });
  it('reads the equipment, collapsed or not, and the applicator reference', () => {
    const s = sprayingSummary({ ...stored, machine: { type: 'Property', value: { idmachine: 'ROMA-1' } },
      hasOperator: { type: 'Relationship', object: 'urn:nkz:cue:acme:aplicador:4' } });
    expect(s.equipment).toBe('ROMA-1');
    expect(s.operatorRef).toBe('urn:nkz:cue:acme:aplicador:4');
    expect(sprayingSummary({ ...stored, machine: { value: [{ idmachine: 'ROMA-2' }] } }).equipment).toBe('ROMA-2');
  });
  it('shows the start time in the parcel zone', () => {
    expect(sprayingSummary(stored, 'Atlantic/Canary').startTime).toBe('08:30');
  });
  it('a default stamp is not a start time', () => {
    expect(sprayingSummary({ ...stored, timeSource: undefined }, 'Europe/Madrid').startTime).toBeNull();
  });
  it('reads terms that arrive as nkz: names or full IRIs, and the stage under any spelling', () => {
    const { productRegistryRef, phenologicalStage, ...rest } = stored;
    const s = sprayingSummary({ ...rest, 'https://nkz-os.org/ns/productRegistryRef': { value: 'ES-2' },
      'nkz:phenologicalStage': { value: '7' } });
    expect(s.registry).toBe('ES-2');
    expect(s.bbch).toBe('07');
  });
  it('keyValues and missing fields: plain values read, absent ones null', () => {
    const s = sprayingSummary({ productName: 'P', productRate: 2 });
    expect(s).toMatchObject({ product: 'P', dose: '2', registry: null, treatedAreaHa: null, target: null,
      startTime: null, bbch: null, cropId: null });
  });
  it('a non-BBCH stage is not shown', () => {
    expect(sprayingSummary({ ...stored, phenologicalStage: { value: 'flowering' } }).bbch).toBeNull();
  });
});

describe('clockTime', () => {
  it('HH:MM in the zone; null for a non-date or a bad zone', () => {
    expect(clockTime('2026-07-01T10:05:00Z', 'Europe/Madrid')).toBe('12:05');
    expect(clockTime('not a date', 'Europe/Madrid')).toBeNull();
    expect(clockTime('2026-07-01T10:05:00Z', 'Not/AZone')).toBeNull();
  });
});
