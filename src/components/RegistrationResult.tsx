import { API_ORIGIN } from '../lib/apiOrigin';
import React, { useState } from 'react';
import { useTranslation } from '@nekazari/sdk';
import { siexRegisterUrl } from '../lib/siexRefusal';
import { canRetry, missingFields, outcomeKeys, registrationTone, retryOutcome, type RegistrationOutcome } from '../lib/registration';

const API_BASE = `${API_ORIGIN}/api/field-operations`;

interface Props {
  operationId: string;
  outcome: RegistrationOutcome;
  onClose: () => void;
}

/** After a treatment is saved: whether it is in the CUE register, and another try when it is not. */
const RegistrationResult: React.FC<Props> = ({ operationId, outcome: first, onClose }) => {
  const { t } = useTranslation('field-operations');
  const [outcome, setOutcome] = useState<RegistrationOutcome>(first);
  const [saving, setSaving] = useState(false);

  async function retry() {
    setSaving(true);
    try {
      const resp = await fetch(siexRegisterUrl(API_BASE, operationId), { method: 'POST', credentials: 'include' });
      setOutcome(retryOutcome(resp.status, await resp.json().catch(() => null)));
    } catch {
      setOutcome({ status: 'not_confirmed' });
    } finally {
      setSaving(false);
    }
  }

  const [headline, ...details] = outcomeKeys(outcome);
  const good = registrationTone(outcome) === 'success';
  const missing = missingFields(outcome);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div role="status" className="relative bg-nkz-surface rounded-xl shadow-2xl w-full max-w-lg mx-4 flex flex-col">
        <div className="p-4 space-y-2">
          <p className={`text-sm font-semibold ${good ? 'text-nkz-success-strong' : 'text-nkz-warning-strong'}`}>{t(headline)}</p>
          {details.map((key) => <p key={key} className="text-sm text-nkz-text-primary">{t(key)}</p>)}
          {missing.length > 0 && (
            <p id="registration-missing" className="text-sm text-nkz-text-primary">
              {t('registration.missingFields', {
                fields: missing.map((f) => t(`registration.field.${f}`, { defaultValue: f })).join(', '),
              })}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 p-4 border-t border-nkz-border">
          {canRetry(outcome) && (
            <button id="registration-retry" type="button" onClick={() => void retry()} disabled={saving}
              className="text-sm font-medium rounded-md px-3 py-1.5 bg-nkz-accent-base text-nkz-text-on-accent disabled:opacity-50">
              {saving ? t('saving') : t('registration.retry')}
            </button>
          )}
          <button id="registration-close" type="button" onClick={onClose}
            className="text-sm text-nkz-text-muted hover:text-nkz-text-primary px-3 py-1.5">{t('close')}</button>
        </div>
      </div>
    </div>
  );
};

export default RegistrationResult;
