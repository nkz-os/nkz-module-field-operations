import React, { useState } from 'react';
import { TreatedSeedFields } from './TreatedSeedFields';
import { EMPTY_SEED, type TreatedSeedForm } from '../lib/treatedSeed';
import {
  seedCorrectionBody, seedCorrectionOutcome, seedCorrectionUrl, seedReadUrl, storedSeed, type SeedCorrectionTone,
} from '../lib/seedCorrection';

interface Props {
  operationId: string;
  apiBase: string;
  t: (key: string, opts?: Record<string, unknown>) => string;
  /** Called after a saved correction, to refresh the list. */
  onSaved: () => void;
}

const INPUT = 'mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base';

const TONES: Record<SeedCorrectionTone, string> = {
  success: 'text-nkz-success-strong', warning: 'text-nkz-warning-strong', error: 'text-nkz-danger-strong',
};

/** Correct the treated seed of a completed sowing. The form always opens on a fresh read of what the sowing has:
 * the list sent is the complete one, so a product left out of a stale form would be dropped. */
export function SeedCorrection({ operationId, apiBase, t, onSaved }: Props) {
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [form, setForm] = useState<TreatedSeedForm>(EMPTY_SEED);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: SeedCorrectionTone } | null>(null);

  async function start() {
    setOpening(true);
    setMessage(null);
    try {
      const resp = await fetch(seedReadUrl(apiBase, operationId), { credentials: 'include' });
      const held = resp.ok ? storedSeed(await resp.json().catch(() => null)) : null;
      if (!held) throw new Error(`treated seed not read: ${resp.status}`);
      setForm(held);
      setReason('');
      setOpen(true);
    } catch {
      setMessage({ text: t('seedCorrection.error.notLoaded'), tone: 'error' });
    } finally {
      setOpening(false);
    }
  }

  async function save() {
    const body = seedCorrectionBody(form, reason);
    if (typeof body === 'string') {
      setMessage({ text: t(body), tone: 'error' });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const resp = await fetch(seedCorrectionUrl(apiBase, operationId), {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const outcome = seedCorrectionOutcome(resp.status, await resp.json().catch(() => null));
      setMessage({ text: outcome.keys.map((k) => t(k.key, k.options)).join(' '), tone: outcome.tone });
      if (outcome.tone !== 'error') {
        setOpen(false);
        onSaved();
      }
    } catch {
      setMessage({ text: t('seedCorrection.error.generic'), tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div id="seed-correction" className="mt-4 space-y-3">
      {!open && (
        <button id="seed-correction-open" type="button" onClick={start} disabled={opening || saving}
          className="w-full rounded-lg border border-nkz-border py-2 text-sm font-semibold text-nkz-text-primary hover:bg-nkz-surface-sunken disabled:opacity-50">
          {opening ? t('loading') : t('seedCorrection.open')}
        </button>
      )}
      {open && (
        <div className="space-y-3 rounded-lg border border-nkz-border p-3">
          <p className="text-xs text-nkz-text-muted">{t('seedCorrection.hint')}</p>
          <TreatedSeedFields id="seed-correction" value={form} onChange={setForm} />
          <label className="block">
            <span className="text-xs font-medium text-nkz-text-muted">{t('seedCorrection.reason')}</span>
            <input id="seed-correction-reason" type="text" value={reason}
              onChange={(e) => setReason(e.target.value)} className={INPUT} />
          </label>
          <div className="flex gap-2">
            <button id="seed-correction-save" type="button" onClick={save} disabled={saving}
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
      {message && <p id="seed-correction-message" role="status" className={`text-sm ${TONES[message.tone]}`}>{message.text}</p>}
    </div>
  );
}
