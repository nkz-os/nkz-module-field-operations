import { describe, expect, it, vi } from 'vitest';
vi.mock('@nekazari/sdk', () => ({ i18n: null }));
import { resources } from '../i18n';
import { SIEX_REFUSALS, siexRefusalKey, siexRegisterUrl } from './siexRefusal';

describe('siexRefusalKey', () => {
  it('maps a known CUE refusal to its key', () => {
    expect(siexRefusalKey({ detail: { error: 'record_withdrawn', estado: 'anulado' } }))
      .toBe('siex.refused.record_withdrawn');
  });

  it('falls back to the generic key for unknown codes, text details and empty bodies', () => {
    expect(siexRefusalKey({ detail: { error: 'something_new' } })).toBe('siex.refused.generic');
    expect(siexRefusalKey({ detail: 'CUE registration failed: boom' })).toBe('siex.refused.generic');
    expect(siexRefusalKey(null)).toBe('siex.refused.generic');
  });

  it('tells a user without the role why', () => {
    expect(siexRefusalKey({ detail: 'Only field_manager or tenant_admin can register in SIEX' }, 403))
      .toBe('siex.refused.forbidden');
  });
});

describe('siex refusal strings', () => {
  for (const [lang, res] of Object.entries(resources)) {
    it(`${lang} explains every refusal`, () => {
      const refused = (res as Record<string, any>).siex?.refused as Record<string, string>;
      for (const code of [...SIEX_REFUSALS, 'generic', 'forbidden']) expect(typeof refused?.[code]).toBe('string');
    });
  }
});

describe('siexRegisterUrl', () => {
  it('is the cue bridge route of the backend, with the operation id encoded', () => {
    expect(siexRegisterUrl('https://api.example/api/field-operations', 'urn:ngsi-ld:AgriParcelOperation:acme:o1'))
      .toBe('https://api.example/api/field-operations/cue/operations/urn%3Angsi-ld%3AAgriParcelOperation%3Aacme%3Ao1/registrar-siex');
  });
});
