import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@nekazari/sdk', () => ({ i18n: null, useTranslation: () => ({
  t: (k: string, o?: Record<string, unknown>) => (o?.fields !== undefined ? `${k}:${o.fields}` : o?.defaultValue !== undefined ? `${k}|${o.defaultValue}` : k),
}) }));
import RegistrationResult from './RegistrationResult';

const html = (outcome: any) => renderToStaticMarkup(<RegistrationResult operationId="op" outcome={outcome} onClose={() => {}} />);

describe('RegistrationResult', () => {
  it('says it is saved and registered, with nothing to retry', () => {
    const h = html({ status: 'registered', faltan: [] });
    expect(h).toContain('registration.registered');
    expect(h).not.toContain('registration-retry');
  });
  it('says why it is not registered and lets the user try again', () => {
    const h = html({ status: 'not_registered', reason: 'unavailable' });
    expect(h).toContain('registration.notRegistered');
    expect(h).toContain('registration.reason.unavailable');
    expect(h).toContain('registration-retry');
  });
  it('never says «not registered» when it is only unconfirmed', () => {
    const h = html({ status: 'not_confirmed' });
    expect(h).toContain('registration.notConfirmed');
    expect(h).not.toContain('registration.notRegistered');
  });
  it('a record CUE judged not valid is a warning, never the green success, and names what is missing', () => {
    const h = html({ status: 'registered', verdict: 'no_valido', faltan: ['aplicador'] });
    expect(h).toContain('registration.registeredNotValid');
    expect(h).not.toContain('registration.registered<');
    expect(h).toContain('text-nkz-warning-strong');
    expect(h).toContain('registration.missingFields:registration.field.aplicador|aplicador');
    // Negative control: a valid record with nothing missing is the green success, with no missing line.
    const ok = html({ status: 'registered', verdict: 'valido', faltan: [] });
    expect(ok).toContain('text-nkz-success-strong');
    expect(ok).not.toContain('registration-missing');
  });
});
