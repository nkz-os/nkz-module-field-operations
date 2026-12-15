import React from 'react';
import type { SprayRequired } from '../lib/sprayingForm';
import { applicatorLabel, equipmentLabel, type SprayMasters } from '../lib/sprayMasters';

const INPUT = 'mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base disabled:opacity-50';
const LABEL = 'text-xs font-medium text-nkz-text-muted';

interface Props {
  /** `machine`: the equipment identifier (free text, the CUE master offered); `hasOperator`: the applicator ref. */
  form: Record<string, unknown>;
  onChange: (f: Record<string, unknown>) => void;
  masters: SprayMasters;
  t: (key: string, opts?: Record<string, unknown>) => string;
  /** Prefix of the element ids (one form per page may hold these fields). */
  idPrefix: string;
  missing?: SprayRequired[];
}

const str = (raw: unknown): string => (typeof raw === 'string' ? raw : '');

/** Application equipment and applicator of a spraying (Orden APA/204/2023, annex II §II.3). */
export function SprayApplicationFields({ form, onChange, masters, t, idPrefix, missing = [] }: Props) {
  const machine = str(form.machine);
  const operator = str(form.hasOperator);
  const listId = `${idPrefix}-equipment-options`;
  // A stored applicator no longer listed (left since) stays selectable as it was.
  const unlisted = operator && !masters.applicators.some((a) => a.ref === operator);

  return (
    <>
      <label className="block">
        <span className={LABEL}>{t('sprayLegal.equipment')}</span>
        <input id={`${idPrefix}-equipment`} type="text" list={listId} value={machine}
          onChange={(e) => onChange({ ...form, machine: e.target.value })} className={INPUT} />
        <datalist id={listId}>
          {masters.equipment.map((e) => (
            <option key={e.idmachine} value={e.idmachine}>
              {equipmentLabel(e)}{e.iteaf_vigente === false ? ` · ${t('sprayLegal.inspectionExpired')}` : ''}
            </option>
          ))}
        </datalist>
        {masters.installed === true && !machine.trim() && (
          <span className="text-xs text-nkz-warning-strong">{t('sprayLegal.equipmentMissing')}</span>
        )}
      </label>
      <label className="block">
        <span className={LABEL}>{t('sprayLegal.applicator')}{missing.includes('hasOperator') ? ' *' : ''}</span>
        <select id={`${idPrefix}-applicator`} value={operator}
          onChange={(e) => onChange({ ...form, hasOperator: e.target.value })} className={INPUT}>
          <option value="">—</option>
          {masters.applicators.map((a) => (
            <option key={a.ref} value={a.ref}>
              {applicatorLabel(a)}{a.carne_vigente === false ? ` · ${t('sprayLegal.cardExpired')}` : ''}
            </option>
          ))}
          {unlisted && <option value={operator}>{t('sprayLegal.applicatorUnlisted')}</option>}
        </select>
        {masters.error && <span className="text-xs text-nkz-warning-strong">{t('sprayLegal.mastersUnavailable')}</span>}
        {!masters.loading && !masters.error && masters.applicators.length === 0 && (
          <span className="text-xs text-nkz-text-muted">{t('sprayLegal.noApplicators')}</span>
        )}
      </label>
      {masters.installed === true && masters.reload && !masters.loading && (masters.error || masters.applicators.length === 0) && (
        <button type="button" onClick={masters.reload} className="text-left text-xs text-nkz-accent-base hover:underline">
          {t('sprayLegal.reloadMasters')}
        </button>
      )}
    </>
  );
}
