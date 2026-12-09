import React, { useState } from 'react';
import { SprayApplicationFields } from './SprayApplicationFields';
import { useSprayMasters } from '../hooks/useSprayMasters';
import { storedMachine, storedOperator } from '../lib/sprayMasters';
import { correctionBody, correctionOutcome, sprayCorrectionUrl } from '../lib/sprayCorrection';

interface Props {
  operation: { id: string } & Record<string, unknown>;
  apiBase: string;
  t: (key: string, opts?: Record<string, unknown>) => string;
  /** Called after a saved correction, to reload the operation. */
  onSaved: () => void;
}

const INPUT = 'mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base';

/** Correct the applicator and the equipment of a completed spraying; the CUE record is rebuilt from them. */
export function SprayCorrection({ operation, apiBase, t, onSaved }: Props) {
  const stored = { machine: storedMachine(operation.machine), hasOperator: storedOperator(operation.hasOperator) };
  const masters = useSprayMasters();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Record<string, unknown>>(stored);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  async function save() {
    const body = correctionBody(form, reason, stored);
    if (typeof body === 'string') {
      setMessage({ text: t(body), ok: false });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const resp = await fetch(sprayCorrectionUrl(apiBase, operation.id), {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const answer = await resp.json().catch(() => null);
      const outcome = correctionOutcome(resp.status, answer);
      const text = outcome.refusal ? `${t(outcome.key)} ${t(outcome.refusal)}` : t(outcome.key);
      setMessage({ text, ok: outcome.ok });
      if (outcome.ok) {
        setOpen(false);
        onSaved();
      }
    } catch {
      setMessage({ text: t('sprayCorrection.error.generic'), ok: false });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div id="spray-correction" className="mt-4 space-y-3">
      {!open && (
        <button id="spray-correction-open" type="button" onClick={() => { setForm(stored); setReason(''); setOpen(true); }}
          className="w-full rounded-lg border border-nkz-border py-2 text-sm font-semibold text-nkz-text-primary hover:bg-nkz-surface-sunken">
          {t('sprayCorrection.open')}
        </button>
      )}
      {open && (
        <div className="space-y-3 rounded-lg border border-nkz-border p-3">
          <p className="text-xs text-nkz-text-muted">{t('sprayCorrection.hint')}</p>
          <SprayApplicationFields idPrefix="spray-correction" form={form} onChange={setForm} masters={masters} t={t} />
          <label className="block">
            <span className="text-xs font-medium text-nkz-text-muted">{t('sprayCorrection.reason')}</span>
            <input id="spray-correction-reason" type="text" value={reason}
              onChange={(e) => setReason(e.target.value)} className={INPUT} />
          </label>
          <div className="flex gap-2">
            <button id="spray-correction-save" type="button" onClick={save} disabled={saving}
              className="flex-1 rounded-lg bg-nkz-accent-base py-2 text-sm font-semibold text-nkz-text-on-accent hover:bg-nkz-accent-strong disabled:opacity-50">
              {saving ? t('saving') : t('save')}
            </button>
            <button type="button" onClick={() => { setOpen(false); setMessage(null); }} disabled={saving}
              className="flex-1 rounded-lg border border-nkz-border py-2 text-sm text-nkz-text-primary hover:bg-nkz-surface-sunken">
              {t('cancel')}
            </button>
          </div>
        </div>
      )}
      {message && (
        <p id="spray-correction-message" className={`text-sm ${message.ok ? 'text-nkz-success-strong' : 'text-nkz-danger-strong'}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
