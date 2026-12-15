import { describe, expect, it } from 'vitest';
import {
  applicatorLabel, applicatorsFrom, cueRequired, equipmentFrom, equipmentLabel, storedMachine, storedOperator,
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
    expect(await loadSprayMasters(fail)).toEqual({ equipment: [], applicators: [], loading: false, error: true, installed: null });
    // A 404 (a wrong path, or no CUE) is an error the user sees, never a silent no-show.
    const missing = async () => new Response('x', { status: 404 });
    expect(await loadSprayMasters(missing)).toEqual({ equipment: [], applicators: [], loading: false, error: true, installed: null });
    const seen: string[] = [];
    const ok = async (url: string) => { seen.push(url); return new Response(JSON.stringify(url.endsWith('/equipos-roma')
      ? [{ numero_roma: 'R-1', nombre: '' }] : [{ ref: REF, nombre: 'Ana', numero_carne_ropo: 'NA-1' }])); };
    const got = await loadSprayMasters(ok);
    expect(got.error).toBe(false);
    expect(got.equipment[0].idmachine).toBe('R-1');
    expect(got.applicators[0].ref).toBe(REF);
    // The public path CUE's own screens call (gateway route), not the blueprint prefix inside the CUE backend.
    expect(seen.map((u) => u.replace(/^.*?\/api\//, '/api/')).sort()).toEqual(
      ['/api/cue/aplicadores-ropo', '/api/cue/equipos-roma', '/api/field-operations/cue/installed']);
    expect(got.installed).toBeNull();  // an answer that is not the route's is never read as yes or no
  });

  describe('whether the tenant has CUE', () => {
    const LISTS = { '/equipos-roma': [], '/aplicadores-ropo': [{ ref: REF, nombre: 'Ana' }] } as Record<string, unknown>;
    const server = (installed: () => Response, lists = 200) => async (url: string) => (url.endsWith('/cue/installed') ? installed()
      : new Response(JSON.stringify(LISTS[url.replace(/^.*\/api\/cue/, '')]), { status: lists }));
    const said = (v: boolean) => () => new Response(JSON.stringify({ installed: v }));

    it('installed: pest and applicator are compulsory', async () => {
      expect(cueRequired(await loadSprayMasters(server(said(true))))).toEqual({ target: true, hasOperator: true });
    });
    it('installed and its lists unreadable: the applicator does not stop the record', async () => {
      const m = await loadSprayMasters(server(said(true), 502));
      expect([m.installed, m.error]).toEqual([true, true]);
      expect(cueRequired(m)).toEqual({ target: true, hasOperator: false });
    });
    it('not installed: nothing more is asked, whatever CUE answers', async () => {
      for (const lists of [200, 403, 404, 502]) {
        const m = await loadSprayMasters(server(said(false), lists));
        expect(m.installed).toBe(false);
        expect(cueRequired(m)).toEqual({ target: false, hasOperator: false });
      }
    });
    it('no answer is unknown, never "not installed"', async () => {
      const down: (() => Response)[] = [() => new Response('{}', { status: 503 }), () => new Response('x', { status: 404 }),
        () => { throw new Error('network'); }, () => new Response('{}')];
      for (const answer of down) {
        const m = await loadSprayMasters(server(answer));
        expect([m.installed, m.error, m.applicators.length]).toEqual([null, false, 1]);
        expect(cueRequired(m)).toEqual({ target: false, hasOperator: false });
      }
    });
  });
});
