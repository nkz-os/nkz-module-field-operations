import React, { useState } from 'react';
import { SprayAssessmentFields } from './SprayAssessmentFields';
import { EFFICACY_VALUES, sprayAssessmentUrl } from '../lib/sprayAssessment';
import { correctionOutcome, type CorrectionTone } from '../lib/sprayCorrection';
import { sprayingSummary } from '../lib/sprayingSummary';

interface Props {
  operationId: string;
  apiBase: string;
  t: (key: string, opts?: Record<string, unknown>) => string;
  /** Read the operation from the broker (and show it); throws when it cannot be read. */
  reload: () => Promise<Record<string, unknown>>;
  onSaved: () => void;
}

const TONES: Record<CorrectionTone, string> = {
  success: 'text-nkz-success-strong', warning: 'text-nkz-warning-strong', error: 'text-nkz-danger-strong',
};

/** Record how a completed spraying worked, also in its CUE record. Opens on a fresh read and sends only
 * what differs from it, so an untouched field is not written back. */
export function SprayAssessment({ operationId, apiBase, t, reload, onSaved }: Props) {
  const [stored, setStored] = useState<Record<string, string>>({});
  const [form, setForm] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: CorrectionTone } | null>(null);

  async function start() {
    setBusy(true);
    setMessage(null);
    try {
      const s = sprayingSummary(await reload());
      // A free text of before is not one of the grades: it stays as it is until one is chosen.
      const efficacy = (EFFICACY_VALUES as readonly string[]).includes(s.efficacy ?? '') ? s.efficacy ?? '' : '';
      const held = { efficacy, notes: s.notes ?? '' };
      setStored(held);
      setForm(held);
    } catch {
      setMessage({ text: t('sprayCorrection.error.notLoaded'), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const body: Record<string, string> = {};
    const given = ['efficacy', 'notes'].map((k) => [k, String(form?.[k] ?? '').trim()]).filter(([, v]) => v);
    for (const [k, v] of given) if (v !== stored[k]) body[k] = v;
    // Nothing new: what it holds is sent again, so the backend repairs a CUE record that did not follow.
    if (Object.keys(body).length === 0) Object.assign(body, Object.fromEntries(given));
    if (Object.keys(body).length === 0) {
      setMessage({ text: t('sprayAssess.nothingNew'), tone: 'error' });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const resp = await fetch(sprayAssessmentUrl(apiBase, operationId), {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const outcome = correctionOutcome(resp.status, await resp.json().catch(() => null), 'sprayAssess');
      const show = (keys: string[], tone: CorrectionTone) => setMessage({ text: keys.map((k) => t(k)).join(' '), tone });
      show(outcome.keys, outcome.tone);
      if (outcome.tone !== 'error') {
        setForm(null);
        onSaved();
        await reload().catch(() => show([...outcome.keys, 'sprayCorrection.done.notReloaded'], 'warning'));
      }
    } catch {
      setMessage({ text: t('sprayCorrection.error.generic'), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div id="spray-assessment" className="mt-4 space-y-3">
      {!form && (
        <button id="spray-assessment-open" type="button" onClick={start} disabled={busy}
          className="w-full rounded-lg border border-nkz-border py-2 text-sm font-semibold text-nkz-text-primary hover:bg-nkz-surface-sunken disabled:opacity-50">
          {busy ? t('loading') : t('sprayAssess.open')}
        </button>
      )}
      {form && (
        <div className="space-y-3 rounded-lg border border-nkz-border p-3">
          <SprayAssessmentFields idPrefix="spray-assessment" form={form} onChange={setForm} t={t} />
          <div className="flex gap-2">
            <button id="spray-assessment-save" type="button" onClick={save} disabled={busy}
              className="flex-1 rounded-lg bg-nkz-accent-base py-2 text-sm font-semibold text-nkz-text-on-accent hover:bg-nkz-accent-strong disabled:opacity-50">
              {busy ? t('saving') : t('save')}
            </button>
            <button type="button" onClick={() => { setForm(null); setMessage(null); }} disabled={busy}
              className="flex-1 rounded-lg border border-nkz-border py-2 text-sm text-nkz-text-primary hover:bg-nkz-surface-sunken">
              {t('cancel')}
            </button>
          </div>
        </div>
      )}
      {message && <p id="spray-assessment-message" className={`text-sm ${TONES[message.tone]}`}>{message.text}</p>}
    </div>
  );
}
