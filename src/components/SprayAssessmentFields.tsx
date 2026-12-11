import React from 'react';
import { EFFICACY_VALUES, NOTES_MAX } from '../lib/sprayAssessment';

const INPUT = 'mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base';
const LABEL = 'text-xs font-medium text-nkz-text-muted';

interface Props {
  form: Record<string, unknown>;
  onChange: (f: Record<string, unknown>) => void;
  t: (key: string) => string;
  idPrefix: string;
}

const str = (raw: unknown): string => (typeof raw === 'string' ? raw : '');

/** Efficacy and remarks of a spraying, both optional: the result is often seen days later. */
export function SprayAssessmentFields({ form, onChange, t, idPrefix }: Props) {
  return (
    <>
      <label className="block">
        <span className={LABEL}>{t('sprayAssess.efficacy')}</span>
        <select id={`${idPrefix}-efficacy`} value={str(form.efficacy)} className={INPUT}
          onChange={(e) => onChange({ ...form, efficacy: e.target.value })}>
          <option value="">—</option>
          {EFFICACY_VALUES.map((v) => <option key={v} value={v}>{t(`sprayAssess.value.${v}`)}</option>)}
        </select>
      </label>
      <label className="block">
        <span className={LABEL}>{t('sprayAssess.notes')}</span>
        <input id={`${idPrefix}-notes`} type="text" maxLength={NOTES_MAX} value={str(form.notes)} className={INPUT}
          onChange={(e) => onChange({ ...form, notes: e.target.value })} />
      </label>
    </>
  );
}
