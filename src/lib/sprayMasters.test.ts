import { describe, expect, it } from 'vitest';
import {
  applicatorLabel, applicatorsFrom, equipmentFrom, equipmentLabel, storedMachine, storedOperator,
} from './sprayMasters';
import { loadSprayMasters } from '../hooks/useSprayMasters';

const REF = 'urn:nkz:cue:acme:aplicador:4';

describe('sprayMasters', () => {
  it('keeps only rows the operation can store', () => {
    expect(equipmentFrom([{ numero_roma: ' 31/100 ', nombre: 'Pulverizador', iteaf_vigente: true }, { nombre: 'sin id' }]))
      .toEqual([{ idmachine: '31/100', nombre: 'Pulverizador', iteaf_vigente: true }]);
    expect(applicatorsFrom([{ ref: REF, nombre: 'Ana', nif: '00000000T', numero_carne_ropo: 'NA-1' }, { nombre: 'sin ref' }]))
      .toEqual([{ ref: REF, nombre: 'Ana', numero_carne_ropo: 'NA-1', carne_vigente: null }]);
    expect(() => equipmentFrom({})).toThrow();
  });

  it('labels', () => {
    expect(applicatorLabel({ ref: REF, nombre: 'Ana', numero_carne_ropo: 'NA-1', carne_vigente: true })).toBe('Ana (NA-1)');
    expect(equipmentLabel({ idmachine: '31/100', nombre: '', iteaf_vigente: null })).toBe('31/100');
  });

  it('reads machine as written and as the broker collapses it', () => {
    expect(storedMachine({ type: 'Property', value: [{ idmachine: 'R-1' }] })).toBe('R-1');
    expect(storedMachine({ type: 'Property', value: { idmachine: 'R-1' } })).toBe('R-1');
    expect(storedMachine([{ id: 'R-2' }])).toBe('R-2');
    expect(storedMachine(undefined)).toBe('');
    expect(storedMachine({ value: ' R-3 ' })).toBe('R-3');
    expect(storedOperator({ type: 'Relationship', object: REF })).toBe(REF);
    expect(storedOperator(null)).toBe('');
  });

  it('a failed list is an error, never an empty master', async () => {
    const fail = async () => new Response('x', { status: 502 });
    expect(await loadSprayMasters(fail)).toEqual({ equipment: [], applicators: [], loading: false, error: true, available: true });
    const old = async () => new Response('x', { status: 404 });
    expect(await loadSprayMasters(old)).toEqual({ equipment: [], applicators: [], loading: false, error: false, available: false });
    const seen: string[] = [];
    const ok = async (url: string) => { seen.push(url); return new Response(JSON.stringify(url.endsWith('/equipos-roma')
      ? [{ numero_roma: 'R-1', nombre: '' }] : [{ ref: REF, nombre: 'Ana', numero_carne_ropo: 'NA-1' }])); };
    const got = await loadSprayMasters(ok);
    expect(got.error).toBe(false);
    expect(got.equipment[0].idmachine).toBe('R-1');
    expect(got.applicators[0].ref).toBe(REF);
    expect(seen.every((u) => u.includes('/api/modules/cue/'))).toBe(true);
  });
});
