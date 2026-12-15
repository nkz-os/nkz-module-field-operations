import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from '@nekazari/sdk';
import { API_ORIGIN } from '../lib/apiOrigin';
import type { ParcelView } from '../lib/recordModel';
import {
  EMPTY_SPRAY_FORM, SPRAY_UNITS, buildSprayRecordBody, canRecordSpraying, isRecorded, sprayParcels,
  sprayRecordErrorKey, sprayRecordMissing, type SprayRecordForm,
} from '../lib/recordSpraying';
import { useStandingCrops, type StandingCropsState } from '../hooks/useStandingCrops';
import { usePesticideValidation, type PesticideValidationState } from '../hooks/usePesticideValidation';
import PesticideValidationBadge from './PesticideValidationBadge';
import { PestField } from './PestField';
import { ProductField } from './ProductField';
import { useProductSearch } from '../hooks/useProductSearch';
import type { CatalogProduct } from '../lib/productCatalog';
import { SprayLegalFields } from './OperationDetail';
import { registrationOf, type RegistrationOutcome } from '../lib/registration';
import RegistrationResult from './RegistrationResult';
import { chosenCrop } from '../lib/sprayingForm';
import { localToday } from './RecordOperationModal';
import { SprayAssessmentFields } from './SprayAssessmentFields';
import { SprayApplicationFields } from './SprayApplicationFields';
import { useSprayMasters } from '../hooks/useSprayMasters';
import { cueRequired, type SprayMasters } from '../lib/sprayMasters';

const NO_MASTERS: SprayMasters = { equipment: [], applicators: [], loading: false, error: false, installed: null };

const API_BASE = `${API_ORIGIN}/api/field-operations`;
const INPUT = 'mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base';
const LABEL = 'text-xs font-medium text-nkz-text-muted';

export interface SprayRecordViewProps {
  loading: boolean;
  loadError: boolean;
  parcels: { id: string; name: string }[];
  form: SprayRecordForm;
  today: string;
  standing: StandingCropsState;
  validation: PesticideValidationState;
  /** Catalogue suggestions for the product name (none while nothing is searched). */
  products?: CatalogProduct[];
  /** CUE equipment and applicators offered (none until loaded). */
  masters?: SprayMasters;
  saving: boolean;
  error: string | null;
  onChange: (form: SprayRecordForm) => void;
  onSubmit: () => void;
  onClose: () => void;
  onRetry: () => void;
}

/** Product and crop the pest suggestions belong to. */
function pestListKey(form: SprayRecordForm, standing: StandingCropsState['data']): string {
  const crop = chosenCrop(form as unknown as Record<string, unknown>, standing) || '';
  return `${form.productRegistryRef.trim()}|${form.productName.trim()}|${crop}`;
}

/** The spraying record form, without data fetching (rendered by the container below and by tests). */
export function SprayRecordView(p: SprayRecordViewProps) {
  const { t } = useTranslation('field-operations');
  const set = (field: keyof SprayRecordForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    p.onChange({ ...p.form, [field]: e.target.value });
  const cue = cueRequired(p.masters);
  const missing = p.form.parcelId ? sprayRecordMissing(p.form, p.standing.data, cue) : [];

  let body: React.ReactNode;
  if (p.loading) {
    body = <p className="text-sm text-nkz-text-muted">{t('record.loading')}</p>;
  } else if (p.loadError) {
    body = (
      <div className="text-sm text-nkz-text-muted">
        <p>{t('record.loadError')}</p>
        <button type="button" onClick={p.onRetry} className="mt-2 text-xs text-nkz-accent-base hover:underline">{t('retry')}</button>
      </div>
    );
  } else if (p.parcels.length === 0) {
    body = <p className="text-sm text-nkz-text-muted">{t('recordSpray.noParcels')}</p>;
  } else {
    body = (
      <div className="space-y-3">
        <label className="block">
          <span className={LABEL}>{t('recordSpray.parcel')}</span>
          <select id="spray-record-parcel" value={p.form.parcelId} onChange={set('parcelId')} className={INPUT}>
            <option value="">—</option>
            {p.parcels.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={LABEL}>{t('record.date')}</span>
          <input id="spray-record-date" type="date" max={p.today} value={p.form.date} onChange={set('date')} className={INPUT} />
        </label>
        <ProductField id="spray-record-product" label={t('recordSpray.productName')} products={p.products ?? []}
          fields={{ productName: p.form.productName, productRegistryRef: p.form.productRegistryRef }}
          onChange={(f) => p.onChange({ ...p.form, ...f })} />
        <PesticideValidationBadge validation={p.validation} t={t} />
        <label className="block">
          <span className={LABEL}>{t('recordSpray.productRegistryRef')}{missing.includes('productRegistryRef') ? ' *' : ''}</span>
          <input id="spray-record-registry" type="text" value={p.form.productRegistryRef} onChange={set('productRegistryRef')}
            className={INPUT} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={LABEL}>{t('recordSpray.productRate')}</span>
            <input id="spray-record-rate" type="text" inputMode="decimal" value={p.form.productRate} onChange={set('productRate')}
              className={INPUT} />
          </label>
          <label className="block">
            <span className={LABEL}>{t('recordSpray.productRateUnit')}{missing.includes('productRateUnit') ? ' *' : ''}</span>
            <select id="spray-record-unit" value={p.form.productRateUnit} onChange={set('productRateUnit')} className={INPUT}>
              {!p.form.productRateUnit && <option value="">—</option>}
              {SPRAY_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </label>
        </div>
        <PestField id="spray-record-target" label={cue.target ? `${t('recordSpray.targetRequired')}${missing.includes('target') ? ' *' : ''}` : t('recordSpray.target')} value={p.form.target}
          pests={p.validation.pests ?? []} listKey={pestListKey(p.form, p.standing.data)}
          onChange={(target) => p.onChange({ ...p.form, target })} />
        {p.form.parcelId && p.form.date && (
          <SprayLegalFields operationType="spraying" form={p.form as unknown as Record<string, unknown>}
            onChange={(f) => p.onChange(f as unknown as SprayRecordForm)} t={t} standing={p.standing} missing={missing} />
        )}
        <SprayApplicationFields idPrefix="spray-record" form={p.form as unknown as Record<string, unknown>}
          onChange={(f) => p.onChange(f as unknown as SprayRecordForm)} masters={p.masters ?? NO_MASTERS} t={t} missing={missing} />
        <SprayAssessmentFields idPrefix="spray-record" form={p.form as unknown as Record<string, unknown>}
          onChange={(f) => p.onChange(f as unknown as SprayRecordForm)} t={t} />
        {missing.length > 0 && <p className="text-xs text-nkz-text-muted">{t(p.masters?.installed === true ? 'sprayLegal.missingWithCue' : 'sprayLegal.missing')}</p>}
        {p.error && <p role="alert" className="text-sm text-nkz-danger">{p.error}</p>}
      </div>
    );
  }
  const ready = !p.loading && !p.loadError && !p.saving && canRecordSpraying(p.form, p.standing, p.masters);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={p.onClose}>
      <div className="relative bg-nkz-surface rounded-xl shadow-2xl w-full max-w-lg mx-4 max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between p-4 border-b border-nkz-border">
          <h2 className="text-nkz-text-primary font-bold text-base">{t('recordSpray.title')}</h2>
          <button type="button" onClick={p.onClose} className="text-nkz-text-muted hover:text-nkz-text-primary text-xl leading-none"
            aria-label={t('close')}>×</button>
        </div>
        <div className="flex-1 overflow-y-auto p-4">{body}</div>
        <div className="flex justify-end gap-2 p-4 border-t border-nkz-border">
          <button type="button" onClick={p.onClose} className="text-sm text-nkz-text-muted hover:text-nkz-text-primary px-3 py-1.5">
            {t('cancel')}
          </button>
          <button id="spray-record-submit" type="button" onClick={p.onSubmit} disabled={!ready}
            className="text-sm font-medium rounded-md px-3 py-1.5 bg-nkz-accent-base text-white disabled:opacity-50">
            {p.saving ? t('record.saving') : t('record.submit')}
          </button>
        </div>
      </div>
    </div>
  );
}

interface Props {
  onClose: () => void;
  onRecorded: (message: string) => void;
}

function newClientId(): string {
  return globalThis.crypto.randomUUID();
}

const RecordSprayingModal: React.FC<Props> = ({ onClose, onRecorded }) => {
  const { t } = useTranslation('field-operations');
  const [parcels, setParcels] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [form, setForm] = useState<SprayRecordForm>({ ...EMPTY_SPRAY_FORM, date: localToday() });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ id: string; message: string; outcome: RegistrationOutcome } | null>(null);
  // One id per treatment: a retry after a lost answer finds the same record instead of a second one.
  const clientId = useRef<string>(newClientId());
  const standing = useStandingCrops(form.parcelId || undefined, form.date);
  const cropId = chosenCrop(form as unknown as Record<string, unknown>, standing.data) || undefined;
  const products = useProductSearch({ query: form.productName, cropId });
  const masters = useSprayMasters();
  const validation = usePesticideValidation({
    parcelId: form.parcelId || undefined, productName: form.productName, registryRef: form.productRegistryRef,
    cropId, date: form.date,
    dose: form.productRate, unit: form.productRateUnit, target: form.target, ready: !standing.loading,
  });

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const resp = await fetch(`${API_BASE}/parcels`, { credentials: 'include' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { parcels: ParcelView[] };
      setParcels(sprayParcels(data.parcels ?? []));
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const change = (next: SprayRecordForm) => {
    // Another parcel or day is another treatment: a new id, never the earlier one's.
    if (next.parcelId !== form.parcelId || next.date !== form.date) clientId.current = newClientId();
    setForm(next);
  };

  const submit = async () => {
    const prepared = buildSprayRecordBody(form, standing.data, clientId.current);
    if (!prepared.ok) {
      setError(t(prepared.errorKey));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const resp = await fetch(`${API_BASE}/operations/record`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(prepared.body),
      });
      const data = await resp.json().catch(() => ({}));
      if (!isRecorded(resp.status)) {
        setError(t(sprayRecordErrorKey(data?.detail?.code), { detail: data?.detail?.detail ?? '' }));
        return;
      }
      const parcel = parcels.find((x) => x.id === form.parcelId)?.name ?? '';
      const message = t('recordSpray.success', { product: form.productName.trim(), parcel, date: form.date });
      const outcome = registrationOf(data);
      if (outcome && data.operation_id) setSaved({ id: data.operation_id, message, outcome });
      else onRecorded(message);
    } catch {
      setError(t('record.error.generic'));
    } finally {
      setSaving(false);
    }
  };

  if (saved) {
    return <RegistrationResult operationId={saved.id} outcome={saved.outcome} onClose={() => onRecorded(saved.message)} />;
  }
  return (
    <SprayRecordView loading={loading} loadError={loadError} parcels={parcels} form={form} today={localToday()}
      standing={standing} validation={validation} products={products} masters={masters} saving={saving} error={error} onChange={change}
      onSubmit={() => void submit()} onClose={onClose} onRetry={() => void load()} />
  );
};

export default RecordSprayingModal;
