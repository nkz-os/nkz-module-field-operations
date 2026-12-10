import React, { useState } from 'react';
import { SprayApplicationFields } from './SprayApplicationFields';
import { useSprayMasters } from '../hooks/useSprayMasters';
import { correctionBody, correctionOutcome, sprayCorrectionUrl, storedCorrection, type CorrectionTone } from '../lib/sprayCorrection';

interface Props {
  operationId: string;
  apiBase: string;
  t: (key: string, opts?: Record<string, unknown>) => string;
  /** Read the operation from the broker (and show it); throws when it cannot be read. */
  reload: () => Promise<Record<string, unknown>>;
  /** Called after a saved correction, to refresh the list. */
  onSaved: () => void;
}

const INPUT = 'mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base';

const TONES: Record<CorrectionTone, string> = {
  success: 'text-nkz-success-strong', warning: 'text-nkz-warning-strong', error: 'text-nkz-danger-strong',
};

/** Correct the applicator and the equipment of a completed spraying; the CUE record is rebuilt from them.
 * The form always opens on a fresh read: saving values read earlier would revert a later correction. */
export function SprayCorrection({ operationId, apiBase, t, reload, onSaved }: Props) {
  const masters = useSprayMasters();
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [stored, setStored] = useState<Record<string, unknown>>({});
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: CorrectionTone } | null>(null);

  async function start() {
    setOpening(true);
    setMessage(null);
    try {
      const held = storedCorrection(await reload());
      setStored(held);
      setForm(held);
      setReason('');
      setOpen(true);
    } catch {
      setMessage({ text: t('sprayCorrection.error.notLoaded'), tone: 'error' });
    } finally {
      setOpening(false);
    }
  }

  async function save() {
    const body = correctionBody(form, reason, stored);
    if (typeof body === 'string') {
      setMessage({ text: t(body), tone: 'error' });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const resp = await fetch(sprayCorrectionUrl(apiBase, operationId), {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const answer = await resp.json().catch(() => null);
      const outcome = correctionOutcome(resp.status, answer);
      const show = (keys: string[], tone: CorrectionTone) => setMessage({ text: keys.map((k) => t(k)).join(' '), tone });
      show(outcome.keys, outcome.tone);
      if (outcome.tone !== 'error') {
        setOpen(false);
        onSaved();
        await reload().catch(() => show([...outcome.keys, 'sprayCorrection.done.notReloaded'], 'warning'));
      }
    } catch {
      setMessage({ text: t('sprayCorrection.error.generic'), tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div id="spray-correction" className="mt-4 space-y-3">
      {!open && (
        <button id="spray-correction-open" type="button" onClick={start} disabled={opening || saving}
          className="w-full rounded-lg border border-nkz-border py-2 text-sm font-semibold text-nkz-text-primary hover:bg-nkz-surface-sunken disabled:opacity-50">
          {opening ? t('loading') : t('sprayCorrection.open')}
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
        <p id="spray-correction-message" className={`text-sm ${TONES[message.tone]}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
