import React, { useState } from 'react';
import PesticideValidationBadge from './PesticideValidationBadge';
import { PestField } from './PestField';
import { ProductField } from './ProductField';
import { SprayApplicationFields } from './SprayApplicationFields';
import { usePesticideValidation } from '../hooks/usePesticideValidation';
import { useProductSearch } from '../hooks/useProductSearch';
import { useSprayMasters } from '../hooks/useSprayMasters';
import { loadStandingCrops, useStandingCrops } from '../hooks/useStandingCrops';
import { SPRAY_UNITS } from '../lib/recordSpraying';
import {
  EMPTY_CORRECTION, correctionBody, correctionDay, correctionOutcome, enclosuresMayNotFit, parcelOf, sprayCorrectionUrl,
  storedCorrection, type CorrectionForm, type CorrectionTone,
} from '../lib/sprayCorrection';
import { localToday } from './RecordOperationModal';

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

const LABEL = 'text-xs font-medium text-nkz-text-muted';

const TONES: Record<CorrectionTone, string> = {
  success: 'text-nkz-success-strong', warning: 'text-nkz-warning-strong', error: 'text-nkz-danger-strong',
};

/** Correct a completed spraying (every register field but the parcel); the CUE record is rebuilt from them.
 * The form always opens on a fresh read: saving values read earlier would revert a later correction. */
export function SprayCorrection({ operationId, apiBase, t, reload, onSaved }: Props) {
  const masters = useSprayMasters();
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [stored, setStored] = useState<CorrectionForm>(EMPTY_CORRECTION);
  const [form, setForm] = useState<CorrectionForm>(EMPTY_CORRECTION);
  const [parcelId, setParcelId] = useState('');
  const [timeZone, setTimeZone] = useState<string | null>(null);
  const standing = useStandingCrops(open ? parcelId : '', open ? form.date : '');
  const products = useProductSearch({ query: open ? form.productName : '', cropId: form.crop_id });
  const validation = usePesticideValidation({
    parcelId, productName: form.productName, registryRef: form.productRegistryRef, cropId: form.crop_id, date: form.date,
    dose: form.productRate, unit: form.productRateUnit, target: form.target, ready: open,
  });
  const crops = standing.data?.crops ?? [];
  const cropListed = crops.some((c) => c.crop_id === form.crop_id);
  const units: string[] = [...SPRAY_UNITS];
  if (form.productRateUnit && !units.includes(form.productRateUnit)) units.push(form.productRateUnit);
  const set = (field: keyof CorrectionForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [field]: e.target.value }));
  const input = (id: string, field: keyof CorrectionForm, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block">
      <span className={LABEL}>{label}</span>
      <input id={`spray-correction-${id}`} type="text" value={form[field]} onChange={set(field)} className={INPUT} {...props} />
    </label>
  );
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: CorrectionTone } | null>(null);

  async function start() {
    setOpening(true);
    setMessage(null);
    try {
      const operation = await reload();
      const parcel = parcelOf(operation);
      const day = correctionDay(operation, null);
      const zone = parcel && day ? (await loadStandingCrops(parcel, day)).data?.timeZone ?? null : null;
      const held = storedCorrection(operation, zone);
      setParcelId(parcel);
      setTimeZone(zone);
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
          {input('date', 'date', t('record.date'), { type: 'date', max: localToday() })}
          <label className="block">
            <span className={LABEL}>{t('sprayLegal.crop')}</span>
            <select id="spray-correction-crop" value={form.crop_id} onChange={set('crop_id')} className={INPUT}>
              {!stored.crop_id && <option value="">—</option>}
              {form.crop_id && !cropListed && <option value={form.crop_id}>{t('sprayCorrection.cropStored')}</option>}
              {crops.map((c) => <option key={c.crop_id} value={c.crop_id}>{c.name || c.species || c.crop_id}</option>)}
            </select>
          </label>
          <ProductField id="spray-correction-product" label={t('recordSpray.productName')} products={products}
            fields={{ productName: form.productName, productRegistryRef: form.productRegistryRef }}
            onChange={(f) => setForm((prev) => ({ ...prev, ...f }))} />
          <PesticideValidationBadge validation={validation} t={t} />
          {input('registry', 'productRegistryRef', t('recordSpray.productRegistryRef'))}
          <div className="grid grid-cols-2 gap-2">
            {input('rate', 'productRate', t('recordSpray.productRate'), { inputMode: 'decimal' })}
            <label className="block">
              <span className={LABEL}>{t('recordSpray.productRateUnit')}</span>
              <select id="spray-correction-unit" value={form.productRateUnit} onChange={set('productRateUnit')} className={INPUT}>
                {!stored.productRateUnit && <option value="">—</option>}
                {units.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </label>
          </div>
          <PestField id="spray-correction-target" label={t('recordSpray.target')} value={form.target} pests={validation.pests ?? []}
            listKey={`${form.productRegistryRef}|${form.productName}|${form.crop_id}`}
            onChange={(target) => setForm((prev) => ({ ...prev, target }))} />
          {input('area', 'treatedAreaHa', t('sprayLegal.treatedAreaHa'), { inputMode: 'decimal' })}
          {input('time', 'startTime', t('sprayLegal.startTime'), { type: 'time', disabled: !timeZone })}
          {input('bbch', 'phenologicalStage', t('sprayLegal.bbch'), { inputMode: 'numeric', maxLength: 2 })}
          <SprayApplicationFields idPrefix="spray-correction" form={{ ...form }}
            onChange={(f) => setForm((prev) => ({ ...prev, ...(f as Partial<CorrectionForm>) }))} masters={masters} t={t} />
          {enclosuresMayNotFit(form, stored) && (
            <p id="spray-correction-enclosures" className="text-xs text-nkz-warning-strong">{t('sprayCorrection.enclosuresStay')}</p>
          )}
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
