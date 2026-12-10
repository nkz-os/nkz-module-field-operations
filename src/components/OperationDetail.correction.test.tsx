import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const roles = vi.hoisted(() => ({ granted: [] as string[] }));
vi.mock('@nekazari/sdk', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  useAuth: () => ({ hasAnyRole: (wanted: string[]) => wanted.some((r) => roles.granted.includes(r)) }),
}));

import OperationDetail from './OperationDetail';
import type { Operation } from './OperationCard';

const spraying = (status: string): Operation => ({
  id: 'urn:ngsi-ld:AgriParcelOperation:t1:x', operationType: { value: 'spraying' }, status: { value: status },
  hasAgriParcel: { object: 'urn:ngsi-ld:AgriParcel:t1:p1' }, workOrder: { value: 'REG-2026-12-04' },
} as unknown as Operation);
const page = (o: Operation, granted: string[]) => {
  roles.granted = granted;
  return renderToStaticMarkup(<OperationDetail parcel="North field" operation={o} onClose={() => {}} onSaved={() => {}} />);
};

describe('OperationDetail: correcting a completed spraying', () => {
  it('a technical consultant or an admin can correct the applicator and equipment', () => {
    expect(page(spraying('completed'), ['TechnicalConsultant'])).toContain('id="spray-correction-open"');
    expect(page(spraying('completed'), ['TenantAdmin'])).toContain('id="spray-correction-open"');
  });

  it('a plain user cannot', () => {
    expect(page(spraying('completed'), ['Farmer'])).not.toContain('spray-correction');
  });

  it('only on a completed spraying: before that the completion form holds the fields', () => {
    expect(page(spraying('incomplete'), ['TenantAdmin'])).not.toContain('spray-correction');
  });
});
