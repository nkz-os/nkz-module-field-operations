import React from 'react';
import { causeKey, ruleKey, type PesticideValidationState } from '../lib/pesticideVerdict';

interface PesticideValidationBadgeProps {
  validation: PesticideValidationState;
  t: (key: string, opts?: Record<string, unknown>) => string;
}

const BADGE_CLASS: Record<string, string> = {
  loading: 'bg-nkz-surface-sunken text-nkz-text-muted',
  authorized: 'bg-nkz-success-soft text-nkz-success-strong',
  not_authorized: 'bg-nkz-danger-soft text-nkz-danger-strong',
  unverified: 'bg-nkz-warning-soft text-nkz-warning',
  needs_registry: 'bg-nkz-surface-sunken text-nkz-text-muted',
  skipped: 'bg-nkz-surface-sunken text-nkz-text-muted',
};

const LABEL_KEY: Record<string, string> = {
  loading: 'spraying.pesticideChecking',
  authorized: 'spraying.pesticideAuthorized',
  not_authorized: 'spraying.pesticideRejected',
  unverified: 'spraying.pesticideUnknown',
  needs_registry: 'spraying.pesticideNeedsRegistry',
  skipped: 'spraying.pesticideSkipped',
};

/** CUE's verdict on the spraying being filled in: only a positive proof is red, the rest is information. */
const PesticideValidationBadge: React.FC<PesticideValidationBadgeProps> = ({ validation, t }) => {
  const { status, causa, motivos = [], catalogueVersion, interval } = validation;
  if (status === 'idle') return null;

  const reasons =
    status === 'not_authorized' ? motivos.map((m) => t(ruleKey(m.rule))) :
    status === 'unverified' ? [t(causeKey(causa))] : [];

  return (
    <div
      className={`mt-1 px-2 py-1 rounded-nkz-md text-nkz-xs ${BADGE_CLASS[status] ?? BADGE_CLASS.unverified}`}
      role="status"
    >
      <span className="font-medium">{t(LABEL_KEY[status] ?? LABEL_KEY.unverified)}</span>
      {reasons.map((r, i) => <div key={i} className="mt-0.5 opacity-90">{r}</div>)}
      {status === 'authorized' && interval && (
        <div className="mt-0.5 opacity-90">{t('spraying.intervalPending', { days: interval.days, date: interval.harvestFrom })}</div>
      )}
      {catalogueVersion && (status === 'authorized' || status === 'not_authorized' || status === 'unverified') && (
        <div className="mt-0.5 opacity-80">{t('spraying.catalogueSource', { date: catalogueVersion })}</div>
      )}
    </div>
  );
};

export default PesticideValidationBadge;
