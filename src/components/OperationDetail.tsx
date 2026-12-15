import { API_ORIGIN } from '../lib/apiOrigin';
import React, { useEffect, useRef, useState } from 'react';
import { useAuth, useTranslation } from '@nekazari/sdk';
import PhotoUpload from './PhotoUpload';
import PlanSummaryPanel from './PlanSummaryPanel';
import { campaignOf, operationDay } from '../lib/planSummary';
import PesticideValidationBadge from './PesticideValidationBadge';
import { usePesticideValidation } from '../hooks/usePesticideValidation';
import { useProductSearch } from '../hooks/useProductSearch';
import { PestField } from './PestField';
import { ProductField } from './ProductField';
import { storedSprayInputs } from '../lib/pesticideVerdict';
import { SPRAY_UNITS } from '../lib/recordSpraying';
import { SprayApplicationFields } from './SprayApplicationFields';
import { useSprayMasters } from '../hooks/useSprayMasters';
import { applicatorLabel, cueRequired, type SprayMasters } from '../lib/sprayMasters';
import {
  NITROGEN_FORMS, formatGrade, nitrogenFormOf, prepareFertilizationBody,
} from '../lib/fertilizerComposition';
import { buildCompleteBody, dateErrorKey, localDay } from '../lib/completeBody';
import { canCorrectSensorOperation, SENSOR_OPERATION_MANAGER_ROLES } from '../lib/sensorOperation';
import { siexRefusalKey, siexRegisterUrl } from '../lib/siexRefusal';
import { registrationOf, type RegistrationOutcome } from '../lib/registration';
import RegistrationResult from './RegistrationResult';
import { fetchOperation } from '../lib/operationRead';
import { SPRAY_CORRECTION_ROLES } from '../lib/sprayCorrection';
import { SprayCorrection } from './SprayCorrection';
import { SeedCorrection } from './SeedCorrection';
import { SprayAssessment } from './SprayAssessment';
import { SprayAssessmentFields } from './SprayAssessmentFields';
import { efficacyText } from '../lib/sprayAssessment';
import {
  chosenCrop, prepareSprayingBody, proposedStartTime, sprayErrorKey, sprayingMissing,
  type SprayRequired, type StandingCrops,
} from '../lib/sprayingForm';
import { useStandingCrops, type StandingCropsState } from '../hooks/useStandingCrops';
import { sprayingSummary } from '../lib/sprayingSummary';
import { asStarted, plannedWindow, startOperation } from '../lib/plannedOperation';
import {
  duplicateChoices, needsDuplicateReview, parseSensorConflict, withSensorOverlap,
  type SensorConflict, type SensorOverlap,
} from '../lib/duplicateWarning';
import type { Operation } from './OperationCard';
import { TreatedSeedFields } from './TreatedSeedFields';
import {
  EMPTY_SEED, seedErrorKey, seedNotices, seedOutcome, seedProducts, seedReady, seedSowingAttrs, type TreatedSeedForm,
} from '../lib/treatedSeed';

interface OperationDetailProps {
  operation: Operation;
  /** The parcel to show, already in words. */
  parcel: string;
  onClose: () => void;
  onSaved: () => void;
}

const API_BASE = `${API_ORIGIN}/api/field-operations`;

// ─── Field form rendered per operationType ────────────────────────────────────
interface FormFieldsProps {
  operationType: string;
  form: Record<string, unknown>;
  onChange: (f: Record<string, unknown>) => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
  parcelId?: string;
  /** Spraying only: crops standing on the completion day and the parcel time zone. */
  standing?: StandingCropsState;
  missing?: SprayRequired[];
  /** Spraying only: the completion day and the values already stored on the operation. */
  day?: string;
  stored?: ReturnType<typeof storedSprayInputs>;
  masters?: SprayMasters;
}

const NO_MASTERS: SprayMasters = { equipment: [], applicators: [], loading: false, error: false, installed: null };
const INPUT_CLASS = 'mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base disabled:opacity-50';
const LABEL_CLASS = 'text-xs font-medium text-nkz-text-muted';

function cropOptionLabel(c: StandingCrops['crops'][number], t: (k: string) => string): string {
  const base = c.name || c.species || c.crop_id;
  return c.role && c.role !== 'main_crop' ? `${base} (${t(`record.role.${c.role}`)})` : base;
}

/** The register's crop, start time and BBCH stage of a spraying (Reg. (EU) 2023/564, annex). */
export function SprayLegalFields({ form, onChange, t, standing, missing = [] }: FormFieldsProps) {
  const data = standing?.data ?? null;
  const crops = data?.crops ?? [];
  const crop = chosenCrop(form, data);
  const required = (field: SprayRequired) => (missing.includes(field) ? ' *' : '');
  const set = (field: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    onChange({ ...form, [field]: e.target.value });

  let cropField: React.ReactNode;
  if (standing?.loading) {
    cropField = <p className="text-xs text-nkz-text-muted">{t('sprayLegal.cropLoading')}</p>;
  } else if (standing?.error) {
    cropField = <p className="text-xs text-nkz-warning-strong">{t('sprayLegal.cropUnavailable')}</p>;
  } else if (crops.length === 0) {
    cropField = <p id="spray-no-crop" className="text-xs text-nkz-text-muted">{t('sprayLegal.noCrop')}</p>;
  } else if (crops.length === 1) {
    cropField = <p id="spray-crop-single" className="text-sm text-nkz-text-primary">{cropOptionLabel(crops[0], t)}</p>;
  } else {
    cropField = (
      <select id="spray-crop" value={crop} onChange={set('crop_id')} className={INPUT_CLASS}>
        <option value="">—</option>
        {crops.map((c) => <option key={c.crop_id} value={c.crop_id}>{cropOptionLabel(c, t)}</option>)}
      </select>
    );
  }
  const noZone = !!data && !data.timeZone;

  return (
    <>
      <label className="block">
        <span className={LABEL_CLASS}>{t('sprayLegal.crop')}{required('crop_id')}</span>
        {cropField}
      </label>
      <label className="block">
        <span className={LABEL_CLASS}>{t('sprayLegal.treatedAreaHa')}{required('treatedAreaHa')}</span>
        <input id="spray-treated-area" type="text" inputMode="decimal" value={(form.treatedAreaHa as string) ?? ''}
          onChange={set('treatedAreaHa')} className={INPUT_CLASS} />
      </label>
      <label className="block">
        <span className={LABEL_CLASS}>{t('sprayLegal.startTime')}</span>
        <input id="spray-start-time" type="time" value={(form.startTime as string) ?? ''} disabled={noZone || !data}
          onChange={set('startTime')} className={INPUT_CLASS} />
        {noZone && <span className="text-xs text-nkz-text-muted">{t('sprayLegal.noTimeZone')}</span>}
      </label>
      <label className="block">
        <span className={LABEL_CLASS}>{t('sprayLegal.bbch')}</span>
        <input id="spray-bbch" type="text" inputMode="numeric" maxLength={2} value={(form.phenologicalStage as string) ?? ''}
          onChange={set('phenologicalStage')} className={INPUT_CLASS} />
      </label>
    </>
  );
}

/** The day a stored operation belongs to: a record's own day (REG-YYYY-MM-DD), else its local day. */
export function storedDay(op: Operation): string {
  const order = op.workOrder?.value ?? '';
  const m = /^REG-(\d{4}-\d{2}-\d{2})$/.exec(order);
  return m ? m[1] : localDay(operationDay(op));
}

/** A completed spraying, read-only: the register fields as stored. */
export function SprayingSummaryView({ operation, standing, t }: {
  operation: Operation;
  standing: StandingCropsState;
  t: (key: string, opts?: Record<string, unknown>) => string;
}) {
  const s = sprayingSummary(operation as unknown as Record<string, unknown>, standing.data?.timeZone ?? undefined);
  const masters = useSprayMasters();
  const named = s.operatorRef ? masters.applicators.find((a) => a.ref === s.operatorRef) : undefined;
  // The name comes from the CUE master; a reference it does not list (left since, or unreadable) is still recorded.
  const applicatorText = named ? applicatorLabel(named) : s.operatorRef ? t('spraySummary.applicatorRecorded') : null;
  const crop = s.cropId ? standing.data?.crops.find((c) => c.crop_id === s.cropId) : undefined;
  const cropText = crop ? cropOptionLabel(crop, t) : s.cropId ? (s.cropId.split(':').pop() ?? s.cropId) : null;
  const rows: [string, string | null][] = [
    ['spraySummary.product', s.product], ['spraySummary.registry', s.registry], ['spraySummary.dose', s.dose],
    ['spraySummary.treatedArea', s.treatedAreaHa], ['spraySummary.target', s.target], ['spraySummary.crop', cropText],
    ['spraySummary.startTime', s.startTime], ['spraySummary.bbch', s.bbch],
    ['spraySummary.equipment', s.equipment], ['spraySummary.applicator', applicatorText],
    ['spraySummary.efficacy', efficacyText(s.efficacy, t)], ['spraySummary.notes', s.notes],
  ];
  return (
    <dl id="spraying-summary" className="mt-4 space-y-2">
      {rows.map(([key, value]) => (
        <div key={key}>
          <dt className="text-xs text-nkz-text-muted">{t(key)}</dt>
          <dd className="text-sm font-semibold text-nkz-text-primary">{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

function FieldInput({
  label, field, type = 'text', inputMode, form, onChange, t,
}: {
  label: string;
  field: string;
  type?: string;
  inputMode?: 'decimal';
  form: Record<string, unknown>;
  onChange: (f: Record<string, unknown>) => void;
  t: (k: string) => string;
}) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-nkz-text-muted">{label}</span>
      <input
        type={type}
        inputMode={inputMode}
        value={(form[field] as string | number) ?? ''}
        onChange={e => onChange({ ...form, [field]: type === 'number' ? Number(e.target.value) : e.target.value })}
        className="mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base"
      />
    </label>
  );
}

function FieldSelect({
  label, field, options, form, onChange,
}: {
  label: string;
  field: string;
  options: { value: string; label: string }[];
  form: Record<string, unknown>;
  onChange: (f: Record<string, unknown>) => void;
}) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-nkz-text-muted">{label}</span>
      <select
        value={(form[field] as string) ?? ''}
        onChange={e => onChange({ ...form, [field]: e.target.value })}
        className="mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base"
      >
        <option value="">—</option>
        {options.map(o => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  );
}

function SprayingFields({ form, onChange, t, parcelId, standing, missing = [], day, stored, masters = NO_MASTERS }: FormFieldsProps) {
  // What the record will carry: the value typed here, else the one stored on the operation.
  const value = (k: keyof NonNullable<FormFieldsProps['stored']>) => {
    const typed = form[k];
    const own = typeof typed === 'string' || typeof typed === 'number' ? String(typed).trim() : '';
    return own || stored?.[k] || '';
  };
  const cropId = chosenCrop(form, standing?.data ?? null) || undefined;
  const typedName = typeof form.productName === 'string' ? form.productName : '';
  const products = useProductSearch({ query: typedName, cropId });
  const validation = usePesticideValidation({
    parcelId, productName: value('productName'), registryRef: value('productRegistryRef'),
    cropId, date: day,
    dose: value('productRate'), unit: value('productRateUnit'), target: value('target'),
    ready: !standing?.loading,
  });

  return (
    <div className="grid grid-cols-1 gap-3">
      <ProductField id="spray-complete-product" label={t('fields.productName')} products={products}
        fields={{ productName: typedName, productRegistryRef: typeof form.productRegistryRef === 'string' ? form.productRegistryRef : '' }}
        onChange={(f) => onChange({ ...form, ...f })} />
      <PesticideValidationBadge validation={validation} t={t} />
      <FieldInput label={t('fields.productRate')} field="productRate" type="number" form={form} onChange={onChange} t={t} />
      <label className="block">
        <span className={LABEL_CLASS}>{t('fields.productRateUnit')}{missing.includes('productRateUnit') ? ' *' : ''}</span>
        <select id="spray-complete-unit" value={value('productRateUnit')}
          onChange={(e) => onChange({ ...form, productRateUnit: e.target.value })} className={INPUT_CLASS}>
          {!value('productRateUnit') && <option value="">—</option>}
          {[...new Set([...SPRAY_UNITS, value('productRateUnit')].filter(Boolean))].map((u) => <option key={u} value={u}>{u}</option>)}
        </select>
      </label>
      <PestField id="spray-complete-target" label={`${t('fields.target')}${missing.includes('target') ? ' *' : ''}`}
        value={typeof form.target === 'string' ? form.target : value('target')}
        pests={validation.pests ?? []} listKey={`${value('productRegistryRef')}|${value('productName')}|${cropId ?? ''}`}
        onChange={(target) => onChange({ ...form, target })} />
      <FieldInput label={`${t('fields.productRegistryRef')}${missing.includes('productRegistryRef') ? ' *' : ''}`}
        field="productRegistryRef" form={form} onChange={onChange} t={t} />
      <FieldSelect
        label={t('fields.applicationMethod')}
        field="applicationMethod"
        form={form}
        onChange={onChange}
        options={[
          { value: 'foliar', label: t('fields.foliar') },
          { value: 'soil', label: t('fields.soil') },
          { value: 'drip', label: t('fields.drip') },
        ]}
      />
      <SprayLegalFields operationType="spraying" form={form} onChange={onChange} t={t} standing={standing} missing={missing} />
      {/* The equipment and applicator the operation already names are shown, not asked for again. */}
      <SprayApplicationFields idPrefix="spray-complete" masters={masters} t={t} missing={missing} onChange={onChange}
        form={{ ...form, machine: form.machine ?? stored?.machine, hasOperator: form.hasOperator ?? stored?.hasOperator }} />
      <SprayAssessmentFields idPrefix="spray-complete" form={form} onChange={onChange} t={t} />
    </div>
  );
}

function FormFields({ operationType, form, onChange, t, parcelId, standing, missing, day, stored, masters }: FormFieldsProps) {
  switch (operationType) {
    case 'sowing':
      return (
        <div className="grid grid-cols-1 gap-3">
          <FieldInput label={t('fields.cropType')}    field="cropType"    form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.variety')}     field="variety"     form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.seedingRate')} field="seedingRate" type="number" form={form} onChange={onChange} t={t} />
          <FieldSelect
            label={t('fields.irrigationRegime')}
            field="irrigationRegime"
            form={form}
            onChange={onChange}
            options={[
              { value: 'irrigated', label: t('fields.irrigated') },
              { value: 'rainfed',   label: t('fields.rainfed') },
            ]}
          />
          <FieldSelect
            label={t('fields.sowingMethod')}
            field="sowingMethod"
            form={form}
            onChange={onChange}
            options={[
              { value: 'direct',       label: t('fields.directSowing') },
              { value: 'conventional', label: t('fields.conventionalSowing') },
            ]}
          />
        </div>
      );
    case 'irrigation':
      return (
        <div className="grid grid-cols-1 gap-3">
          <FieldInput label={t('fields.waterVolume')}     field="waterVolume"     type="number" form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.waterPerHectare')} field="waterPerHectare" type="number" form={form} onChange={onChange} t={t} />
        </div>
      );
    case 'fertilization':
      return (
        <div className="grid grid-cols-1 gap-3">
          <FieldInput label={t('fields.fertilizerType')}        field="fertilizerType"        form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.fertilizerRate')}        field="fertilizerRate"        type="number" form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.fertilizerComposition')} field="fertilizerComposition" form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.nitrogenContent')}            field="nitrogenContent"            inputMode="decimal" form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.phosphorusPentoxideContent')} field="phosphorusPentoxideContent" inputMode="decimal" form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.potassiumOxideContent')}      field="potassiumOxideContent"      inputMode="decimal" form={form} onChange={onChange} t={t} />
          <FieldSelect
            label={t('fields.nitrogenForm')}
            field="nitrogenForm"
            form={form}
            onChange={onChange}
            options={NITROGEN_FORMS.map(f => ({ value: f, label: t(`fields.nitrogenForms.${f}`) }))}
          />
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={(form['organicFertilizer'] as boolean) ?? false}
              onChange={e => onChange({ ...form, organicFertilizer: e.target.checked })}
              className="rounded border-nkz-border"
            />
            <span className="text-sm text-nkz-text-primary">{t('fields.organicFertilizer')}</span>
          </label>
        </div>
      );
    case 'spraying':
      return (
        <SprayingFields
          operationType={operationType}
          form={form}
          onChange={onChange}
          t={t}
          parcelId={parcelId}
          standing={standing}
          missing={missing}
          day={day}
          stored={stored}
          masters={masters}
        />
      );
    case 'tillage':
      return (
        <div className="grid grid-cols-1 gap-3">
          <FieldSelect
            label={t('fields.tillageType')}
            field="tillageType"
            form={form}
            onChange={onChange}
            options={[
              { value: 'ploughing', label: t('fields.ploughing') },
              { value: 'harrowing', label: t('fields.harrowing') },
              { value: 'cultivating', label: t('fields.cultivating') },
              { value: 'rolling', label: t('fields.rolling') },
              { value: 'subsoiling', label: t('fields.subsoiling') },
              { value: 'roller_crimper', label: t('fields.rollerCrimper') },
              { value: 'mowing', label: t('fields.coverMowing') },
            ]}
          />
          <FieldInput label={t('fields.tillageDepth')} field="tillageDepth" type="number" form={form} onChange={onChange} t={t} />
        </div>
      );
    case 'harvesting':
      return (
        <div className="grid grid-cols-1 gap-3">
          <FieldInput label={t('fields.harvestedWeight')} field="harvestedWeight" type="number" form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.moisture')} field="moisture" type="number" form={form} onChange={onChange} t={t} />
          <FieldSelect
            label={t('fields.harvestDestination')}
            field="harvestDestination"
            form={form}
            onChange={onChange}
            options={[
              { value: 'storage', label: t('fields.storage') },
              { value: 'sale', label: t('fields.sale') },
              { value: 'feed', label: t('fields.feed') },
            ]}
          />
        </div>
      );
    case 'haymaking':
      return (
        <div className="grid grid-cols-1 gap-3">
          <FieldInput label={t('fields.cropType')} field="cropType" form={form} onChange={onChange} t={t} />
          <FieldSelect
            label={t('fields.swathType')}
            field="swathType"
            form={form}
            onChange={onChange}
            options={[
              { value: 'tedding', label: t('fields.tedding') },
              { value: 'raking', label: t('fields.raking') },
              { value: 'mowing', label: t('fields.mowing') },
            ]}
          />
          <FieldInput label={t('fields.moisture')} field="moisture" type="number" form={form} onChange={onChange} t={t} />
        </div>
      );
    case 'baling':
      return (
        <div className="grid grid-cols-1 gap-3">
          <FieldInput label={t('fields.cropType')} field="cropType" form={form} onChange={onChange} t={t} />
          <FieldSelect
            label={t('fields.baleType')}
            field="baleType"
            form={form}
            onChange={onChange}
            options={[
              { value: 'round', label: t('fields.round') },
              { value: 'square', label: t('fields.square') },
            ]}
          />
          <FieldInput label={t('fields.baleCount')} field="baleCount" type="number" form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.baleWeight')} field="baleWeight" type="number" form={form} onChange={onChange} t={t} />
        </div>
      );
    case 'scouting':
      return (
        <div className="grid grid-cols-1 gap-3">
          <FieldSelect
            label={t('fields.platformType')}
            field="platformType"
            form={form}
            onChange={onChange}
            options={[
              { value: 'drone', label: t('fields.drone') },
              { value: 'rover', label: t('fields.rover') },
              { value: 'satellite', label: t('fields.satellite') },
              { value: 'manual', label: t('fields.manualInspection') },
            ]}
          />
          <FieldInput label={t('fields.sensorType')} field="sensorType" form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.coveragePct')} field="coveragePct" type="number" form={form} onChange={onChange} t={t} />
          <FieldInput label={t('fields.notes')} field="notes" form={form} onChange={onChange} t={t} />
        </div>
      );
    default:
      return <p className="text-nkz-text-muted text-sm">{t('fields.noSpecificFields')}</p>;
  }
}

// ─── Extrapolation preview ────────────────────────────────────────────────────
interface ExtrapolatePreviewProps {
  areaCovered: number;
  parcelAreaHa: number;
  setParcelAreaHa: (v: number) => void;
  onConfirm: () => void;
  saving: boolean;
  t: (k: string) => string;
}

function ExtrapolatePreview({
  areaCovered, parcelAreaHa, setParcelAreaHa, onConfirm, saving, t,
}: ExtrapolatePreviewProps) {
  const factor = parcelAreaHa > 0 ? parcelAreaHa / areaCovered : 0;

  return (
    <div className="mt-2 p-3 bg-nkz-info-soft rounded-lg border border-nkz-info-light">
      <p className="text-xs font-semibold text-nkz-info-strong mb-2">{t('extrapolate.preview')}</p>
      <label className="block text-xs text-nkz-text-muted">
        {t('extrapolate.parcelAreaHa')}
        <input
          type="number"
          min={areaCovered}
          step={0.1}
          value={parcelAreaHa || ''}
          onChange={e => setParcelAreaHa(Number(e.target.value))}
          className="mt-0.5 block w-full rounded border border-nkz-border px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-nkz-accent-base"
        />
      </label>
      {parcelAreaHa > 0 && (
        <p className="mt-2 text-xs text-nkz-info-strong font-mono bg-nkz-surface p-2 rounded border border-nkz-info-light">
          ({areaCovered} Ha {t('extrapolate.registered')} / {parcelAreaHa} Ha {t('extrapolate.total')}) × {t('extrapolate.values')}
          {' = '}
          <strong>×{factor.toFixed(3)}</strong>
        </p>
      )}
      <button
        id="extrapolate-confirm"
        onClick={onConfirm}
        disabled={!parcelAreaHa || parcelAreaHa <= areaCovered || saving}
        className="mt-2 w-full text-xs bg-nkz-info hover:bg-nkz-info-strong disabled:opacity-50 text-white font-semibold py-1.5 rounded transition-colors"
      >
        {saving ? t('saving') : t('extrapolate.confirm')}
      </button>
    </div>
  );
}

// ─── Main OperationDetail modal ───────────────────────────────────────────────
const OperationDetail: React.FC<OperationDetailProps> = ({ operation: given, parcel, onClose, onSaved }) => {
  const { t } = useTranslation('field-operations');
  // Started here: the same detail goes on as work in progress, with the start the API wrote.
  const [startedHere, setStartedHere]           = useState<string | null>(null);
  // Read again from the broker: `given` is what the list held when the row was clicked.
  const [reread, setReread]                     = useState<Operation | null>(null);
  const operation = reread?.id === given.id ? reread : startedHere ? asStarted(given, startedHere) : given;
  const [starting, setStarting]                 = useState(false);

  const [form, setForm]                         = useState<Record<string, unknown>>({});
  const [parcelAreaHa, setParcelAreaHa]         = useState<number>(0);
  const [showExtrapolate, setShowExtrapolate]   = useState(false);
  const [saving, setSaving]                     = useState(false);
  const [siexSaving, setSiexSaving]             = useState(false);
  const [registration, setRegistration]         = useState<RegistrationOutcome | null>(null);
  const [actionError, setActionError]           = useState<string | null>(null);
  const [seed, setSeed]                         = useState<TreatedSeedForm>(EMPTY_SEED);
  // The sowing was completed but its uses of treated seed were not saved: what to send again.
  const [seedRetry, setSeedRetry]               = useState<unknown[] | null>(null);
  const today                                   = localDay();
  const [completedOn, setCompletedOn]           = useState<string>(today);
  const [sensorMode, setSensorMode]             = useState<'correct' | 'revoke' | null>(null);
  const [newDose, setNewDose]                   = useState('');
  const [sensorReason, setSensorReason]         = useState('');
  const [sensorConflict, setSensorConflict]     = useState<SensorConflict | null>(null);

  const status    = operation.status?.value ?? '';
  const opType    = operation.operationType?.value ?? '';
  const dataSource = operation.dataSource?.value ?? 'manual';

  const hasIsobus     = dataSource === 'isobus' || dataSource === 'mixed';
  const areaCovered   = operation.areaCovered?.value ?? null;
  const hasMachineData = hasIsobus && (
    operation.fuelUsed?.value != null ||
    operation.engineHours?.value != null ||
    areaCovered != null
  );

  const canExtrapolate = areaCovered != null && status === 'incomplete';
  const canSiex        = ['spraying', 'fertilization'].includes(opType) && status === 'completed';
  const canEdit        = ['incomplete', 'in_progress', 'ended', 'needs_review'].includes(status);
  const auth = useAuth();
  const canCorrectSensor = canCorrectSensorOperation(status, dataSource, opType)
    && auth.hasAnyRole(SENSOR_OPERATION_MANAGER_ROLES);
  const isSensorManager = auth.hasAnyRole(SENSOR_OPERATION_MANAGER_ROLES);
  const showDuplicateBanner = needsDuplicateReview(
    status, dataSource, opType, operation['possibleDuplicateOf'], operation['duplicateReview'],
  );
  const sprayEditable = opType === 'spraying' && canEdit;
  const standing = useStandingCrops(sprayEditable ? operation.hasAgriParcel?.object : undefined, completedOn);
  const masters = useSprayMasters(sprayEditable);
  const sprayMissing = sprayEditable
    ? sprayingMissing(form, standing.data, storedSprayInputs(operation as unknown as Record<string, unknown>), cueRequired(masters)) : [];
  const sprayShown = opType === 'spraying' && status === 'completed';
  const planned = plannedWindow(operation as unknown as Record<string, unknown>);
  // The crop's name and the parcel zone (for the start time) of a stored spraying, read like the form reads them.
  const shownCrops = useStandingCrops(sprayShown ? operation.hasAgriParcel?.object : undefined, sprayShown ? storedDay(operation) : '');
  // The moment "start" was pressed is offered as the start time; the user confirms or clears it.
  const proposal = useRef<{ day: string; value: string } | null>(null);
  useEffect(() => {
    if (!sprayEditable || !standing.data) return;
    const current = form.startTime as string | undefined;
    if (proposal.current && proposal.current.day !== completedOn && current === proposal.current.value) {
      proposal.current = null;
      setForm((f: Record<string, unknown>) => ({ ...f, startTime: '' }));  // proposed for another day: never carried over
      return;
    }
    if (current !== undefined) return;
    const value = proposedStartTime(operation, standing.data.timeZone, completedOn);
    if (value) {
      proposal.current = { day: completedOn, value };
      setForm((f: Record<string, unknown>) => ({ ...f, startTime: value }));
    }
  }, [sprayEditable, standing.data, completedOn]);  // eslint-disable-line react-hooks/exhaustive-deps
  const grade      = opType === 'fertilization' ? formatGrade(operation) : null;
  const nForm      = opType === 'fertilization' ? nitrogenFormOf(operation) : null;

  async function rereadOperation(): Promise<Record<string, unknown>> {
    const held = await fetchOperation(API_BASE, operation.id);
    setReread(held);
    return held as unknown as Record<string, unknown>;
  }

  async function handleStart() {
    setStarting(true);
    setActionError(null);
    const result = await startOperation(API_BASE, operation.id);
    setStarting(false);
    if (!result.ok) {
      setActionError(t(result.errorKey));
      return;
    }
    setStartedHere(result.startedAt);
    onSaved();  // the list shows it in progress; this detail stays open to complete it
  }

  async function handleComplete(overlap?: SensorOverlap) {
    let payload: Record<string, unknown> = form;
    if (opType === 'fertilization') {
      const prepared = prepareFertilizationBody(form);
      if (!prepared.ok) {
        setActionError(t(prepared.errorKey));
        return;
      }
      payload = prepared.body;
    }
    if (opType === 'spraying') {
      const prepared = prepareSprayingBody(form, standing.data);
      if (!prepared.ok) {
        setActionError(t(prepared.errorKey));
        return;
      }
      payload = prepared.body;
    }
    // Lot and kg go with the completion; the products are added once the sowing is completed.
    if (opType === 'sowing') payload = { ...payload, ...seedSowingAttrs(seed) };
    setSaving(true);
    setActionError(null);
    setSensorConflict(null);
    try {
      const completeBody = buildCompleteBody(payload, completedOn);
      const resp = await fetch(
        `${API_BASE}/operations/${encodeURIComponent(operation.id)}/complete`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(overlap ? withSensorOverlap(completeBody, overlap) : completeBody),
        }
      );
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        const detail = err.detail;
        const conflict = resp.status === 409 ? parseSensorConflict(detail) : null;
        if (conflict) {
          setSensorConflict(conflict);
          return;
        }
        const dateKey = typeof detail === 'object' ? dateErrorKey(detail?.code) : null;
        if (dateKey) throw new Error(t(dateKey));
        const seedKey = typeof detail === 'object' ? seedErrorKey(detail?.code) : null;
        if (seedKey) throw new Error(t(seedKey));
        const sprayKey = typeof detail === 'object' ? sprayErrorKey(detail?.code) : null;
        if (sprayKey) throw new Error(t(sprayKey));
        throw new Error(
          typeof detail === 'string' ? detail : (detail?.detail ?? `HTTP ${resp.status}`),
        );
      }
      const answer = await resp.json().catch(() => null);
      const outcome = opType === 'spraying' ? registrationOf(answer) : null;
      const products = opType === 'sowing' ? seedProducts(seed) : {};
      if ('treatedSeed' in products) {
        onSaved();  // the sowing is completed; its treated seed follows
        await addTreatedSeed(products.treatedSeed as unknown[]);
        return;
      }
      onSaved();
      if (outcome) setRegistration(outcome);  // the result takes the place of this detail until it is closed
      else onClose();
    } catch (e) {
      setActionError(String(e));
    } finally {
      setSaving(false);
    }
  }

  /**
   * Add the treated seed of the sowing just completed (only adds). On any failure the sowing stays completed
   * and the retry button sends the same products again; a server without the route (404) says so.
   */
  async function addTreatedSeed(products: unknown[]) {
    setSaving(true);
    setActionError(null);
    try {
      const sent = { treatedSeed: products };
      const resp = await fetch(
        `${API_BASE}/operations/${encodeURIComponent(operation.id)}/treated-seed`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sent),
        }
      );
      const answer = await resp.json().catch(() => null);
      if (resp.status === 404 && !answer?.detail?.code) {
        // The framework's own «Not Found»: a server without the route. Any other text: say what it says.
        setSeedRetry(null);
        const detail = answer?.detail;
        setActionError(detail === 'Not Found' || typeof detail !== 'string' ? t('seed.error.notSupported') : detail);
        return;
      }
      if (!resp.ok) {
        setSeedRetry(products);
        const key = seedErrorKey(answer?.detail?.code);
        setActionError(key ? t(key) : t('seed.error.treated_seed_not_saved'));
        return;
      }
      setSeedRetry(null);
      const notices = seedNotices(seedOutcome(sent, answer));
      if (notices.length) {
        setActionError(notices.map((n) => t(n.key, n.options)).join(' '));
        return;
      }
      onClose();
    } catch {
      setSeedRetry(products);
      setActionError(t('seed.error.treated_seed_not_saved'));
    } finally {
      setSaving(false);
    }
  }

  async function handleExtrapolate() {
    setSaving(true);
    setActionError(null);
    try {
      const resp = await fetch(
        `${API_BASE}/operations/${encodeURIComponent(operation.id)}/extrapolate`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parcel_area_ha: parcelAreaHa }),
        }
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      onSaved();
      onClose();
    } catch (e) {
      setActionError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleSensorAction() {
    if (!sensorMode) return;
    const reason = sensorReason.trim();
    const dose = Number(newDose);
    if (!reason) {
      setActionError(t('sensorOp.reasonRequired'));
      return;
    }
    if (sensorMode === 'correct' && !(dose > 0)) {
      setActionError(t('sensorOp.doseInvalid'));
      return;
    }
    setSaving(true);
    setActionError(null);
    try {
      const resp = await fetch(
        `${API_BASE}/operations/${encodeURIComponent(operation.id)}/${sensorMode === 'correct' ? 'correct' : 'cancel'}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            sensorMode === 'correct'
              ? { waterPerHectare: dose, reason }
              : { cancellationReason: reason },
          ),
        }
      );
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(typeof err.detail === 'string' ? err.detail : `HTTP ${resp.status}`);
      }
      onSaved();
      onClose();
    } catch (e) {
      setActionError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleKeepBoth() {
    setSaving(true);
    setActionError(null);
    try {
      const resp = await fetch(
        `${API_BASE}/operations/${encodeURIComponent(operation.id)}/duplicate-review`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision: 'keep_both' }),
        }
      );
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(typeof err.detail === 'string' ? err.detail : `HTTP ${resp.status}`);
      }
      onSaved();
      onClose();
    } catch (e) {
      setActionError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleSiex() {
    setSiexSaving(true);
    setActionError(null);
    try {
      const resp = await fetch(siexRegisterUrl(API_BASE, operation.id), { method: 'POST', credentials: 'include' });
      if (!resp.ok) {
        // CUE's refusal comes back in `detail`; anything else is the generic message.
        const body = await resp.json().catch(() => null);
        setActionError(t(siexRefusalKey(body, resp.status)));
        return;
      }
      onSaved();
    } catch {
      setActionError(t('siex.refused.generic'));
    } finally {
      setSiexSaving(false);
    }
  }

  if (registration) {
    return <RegistrationResult operationId={operation.id} outcome={registration} onClose={() => { onSaved(); onClose(); }} />;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
      id="operation-detail-overlay"
    >
      <div
        className="relative bg-nkz-surface rounded-xl shadow-2xl w-full max-w-3xl mx-4 max-h-[90vh] flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-nkz-border">
          <div>
            <h2 className="text-nkz-text-primary font-bold text-base">
              {t(`operationTypes.${opType}`)}
            </h2>
            <p id="operation-parcel" className="text-sm text-nkz-text-primary mt-0.5">📍 {parcel}</p>
            <p className="text-xs text-nkz-text-muted mt-0.5">
              {operation.workOrder?.value ?? '—'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${
              status === 'needs_review' ? 'bg-nkz-danger-soft text-nkz-danger-strong' :
              ['incomplete', 'in_progress', 'ended'].includes(status) ? 'bg-nkz-warning-soft text-nkz-warning-strong' :
              status === 'planned'      ? 'bg-nkz-info-soft text-nkz-info-strong' :
              status === 'completed'    ? 'bg-nkz-success-soft text-nkz-success-strong' :
              'bg-nkz-surface text-nkz-text-muted'
            }`}>
              {t(`statuses.${status}`)}
            </span>
            <button
              id="operation-detail-close"
              onClick={onClose}
              className="text-nkz-text-muted hover:text-nkz-text-primary text-xl leading-none"
              aria-label={t('close')}
            >
              ×
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto">
          <div className={`p-4 ${hasMachineData || hasIsobus ? 'grid grid-cols-2 gap-4' : ''}`}>

            {/* LEFT: Machine data (ISOBUS, read-only) */}
            {(hasMachineData || hasIsobus) && (
              <div className="border-r border-nkz-border pr-4">
                <h3 className="text-xs font-semibold text-nkz-text-muted uppercase tracking-wide mb-3">
                  📡 {t('machineData.title')}
                </h3>
                {hasMachineData ? (
                  <dl className="space-y-2">
                    {operation.fuelUsed?.value != null && (
                      <div>
                        <dt className="text-xs text-nkz-text-muted">{t('machineData.fuelUsed')}</dt>
                        <dd className="text-sm font-semibold text-nkz-text-primary">
                          {operation.fuelUsed.value} L
                        </dd>
                      </div>
                    )}
                    {operation.engineHours?.value != null && (
                      <div>
                        <dt className="text-xs text-nkz-text-muted">{t('machineData.engineHours')}</dt>
                        <dd className="text-sm font-semibold text-nkz-text-primary">
                          {operation.engineHours.value} h
                        </dd>
                      </div>
                    )}
                    {areaCovered != null && (
                      <div>
                        <dt className="text-xs text-nkz-text-muted">{t('machineData.areaCovered')}</dt>
                        <dd className="text-sm font-semibold text-nkz-text-primary">
                          {areaCovered} Ha
                        </dd>
                      </div>
                    )}
                  </dl>
                ) : (
                  <p className="text-sm text-nkz-text-muted italic">
                    {t('machineData.noData')}
                  </p>
                )}

                {/* Extrapolate section */}
                {canExtrapolate && (
                  <div className="mt-4">
                    <button
                      id="extrapolate-toggle"
                      onClick={() => setShowExtrapolate(v => !v)}
                      className="text-xs text-nkz-info hover:underline font-medium"
                    >
                      📐 {t('extrapolate.trigger')}
                    </button>
                    {showExtrapolate && (
                      <ExtrapolatePreview
                        areaCovered={areaCovered!}
                        parcelAreaHa={parcelAreaHa}
                        setParcelAreaHa={setParcelAreaHa}
                        onConfirm={handleExtrapolate}
                        saving={saving}
                        t={t}
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            {/* RIGHT: Human form */}
            <div className={hasMachineData || hasIsobus ? '' : 'col-span-2'}>
              <h3 className="text-xs font-semibold text-nkz-text-muted uppercase tracking-wide mb-3">
                ✏️ {t('form.title')}
              </h3>

              {status === 'in_progress' && (
                <p id="operation-in-progress" className="text-sm text-nkz-text-muted italic mb-3">{t('inProgress.hint')}</p>
              )}
              {canEdit ? (
            <>
            <FormFields
              operationType={opType}
              form={form}
              onChange={setForm}
              t={t}
              parcelId={operation.hasAgriParcel?.object}
              standing={standing}
              missing={sprayMissing}
              day={completedOn}
              stored={storedSprayInputs(operation as unknown as Record<string, unknown>)}
              masters={masters}
            />
            {opType === 'sowing' && (
              <div className="mt-4">
                <TreatedSeedFields id="complete-seed" value={seed} onChange={setSeed} />
              </div>
            )}
            </>
              ) : (
                <>
                  <p className="text-sm text-nkz-text-muted italic">
                    {t(status === 'planned' ? 'planned.hint' : 'form.readOnly')}
                  </p>
                  {sprayShown && <SprayingSummaryView operation={operation} standing={shownCrops} t={t} />}
                  {sprayShown && (
                    <SprayAssessment key={`assess-${operation.id}`} operationId={operation.id}
                      apiBase={API_BASE} t={t} onSaved={onSaved} reload={rereadOperation} />
                  )}
                  {sprayShown && auth.hasAnyRole(SPRAY_CORRECTION_ROLES) && (
                    <SprayCorrection key={operation.id} operationId={operation.id}
                      apiBase={API_BASE} t={t} onSaved={onSaved}
                      reload={rereadOperation} />
                  )}
                  {opType === 'sowing' && status === 'completed' && auth.hasAnyRole(SPRAY_CORRECTION_ROLES) && (
                    <SeedCorrection key={`seed-${operation.id}`} operationId={operation.id}
                      apiBase={API_BASE} t={t} onSaved={onSaved} />
                  )}
                  {(grade || nForm) && (
                    <dl className="mt-4 space-y-2">
                      {grade && (
                        <div>
                          <dt className="text-xs text-nkz-text-muted">{t('fields.compositionGrade')}</dt>
                          <dd className="text-sm font-semibold text-nkz-text-primary">{grade}</dd>
                        </div>
                      )}
                      {nForm && (
                        <div>
                          <dt className="text-xs text-nkz-text-muted">{t('fields.nitrogenForm')}</dt>
                          <dd className="text-sm font-semibold text-nkz-text-primary">{t(`fields.nitrogenForms.${nForm}`)}</dd>
                        </div>
                      )}
                    </dl>
                  )}
                </>
              )}

              {/* Photo upload (all editable operations) */}
              {canEdit && (
                <PhotoUpload
                  operationId={operation.id}
                  currentUrl={(operation['labelPhoto'] as { value?: { url?: string } } | undefined)?.value?.url}
                />
              )}

              {operation.hasAgriParcel?.object && (
                <PlanSummaryPanel parcelId={operation.hasAgriParcel.object}
                                  campaign={campaignOf(operationDay(operation))} />
              )}

              {/* Meter irrigation flagged as a possible duplicate of a manual record */}
              {showDuplicateBanner && (
                <div id="duplicate-review-banner" className="mt-4 space-y-2 rounded-lg border border-nkz-warning-strong bg-nkz-warning-soft p-3">
                  <p className="text-sm text-nkz-warning-strong">{t('sensorOp.possibleDuplicate')}</p>
                  <div className="flex gap-2">
                    <button
                      id="duplicate-keep-both-btn"
                      onClick={handleKeepBoth}
                      disabled={saving}
                      className="flex-1 text-sm px-3 py-2 rounded-lg border border-nkz-border text-nkz-text-primary hover:bg-nkz-surface-sunken disabled:opacity-50 transition-colors"
                    >
                      {t('sensorOp.keepBoth')}
                    </button>
                    {isSensorManager && (
                      <button
                        id="duplicate-revoke-btn"
                        onClick={() => setSensorMode('revoke')}
                        className="flex-1 text-sm px-3 py-2 rounded-lg border border-nkz-danger text-nkz-danger-strong hover:bg-nkz-danger-soft transition-colors"
                      >
                        {t('sensorOp.revoke')}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Sensor-origin irrigation: correct the dose or revoke */}
              {canCorrectSensor && (
                <div className="mt-4 space-y-2">
                  <div className="flex gap-2">
                    <button
                      id="sensor-correct-btn"
                      onClick={() => setSensorMode('correct')}
                      className="flex-1 text-sm px-3 py-2 rounded-lg border border-nkz-border text-nkz-text-primary hover:bg-nkz-surface-sunken transition-colors"
                    >
                      {t('sensorOp.correct')}
                    </button>
                    <button
                      id="sensor-revoke-btn"
                      onClick={() => setSensorMode('revoke')}
                      className="flex-1 text-sm px-3 py-2 rounded-lg border border-nkz-danger text-nkz-danger-strong hover:bg-nkz-danger-soft transition-colors"
                    >
                      {t('sensorOp.revoke')}
                    </button>
                  </div>
                  {sensorMode && (
                    <div className="space-y-2">
                      {sensorMode === 'correct' && (
                        <label className="block">
                          <span className="text-xs font-medium text-nkz-text-muted">{t('sensorOp.newDose')}</span>
                          <input
                            id="sensor-dose-input"
                            type="number"
                            min={0}
                            value={newDose}
                            onChange={e => setNewDose(e.target.value)}
                            className="mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-surface-sunken px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base"
                          />
                        </label>
                      )}
                      <label className="block">
                        <span className="text-xs font-medium text-nkz-text-muted">{t('sensorOp.reason')}</span>
                        <input
                          id="sensor-reason-input"
                          type="text"
                          value={sensorReason}
                          onChange={e => setSensorReason(e.target.value)}
                          className="mt-0.5 block w-full rounded-md border border-nkz-border bg-nkz-surface-sunken px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base"
                        />
                      </label>
                      <button
                        id="sensor-confirm-btn"
                        onClick={handleSensorAction}
                        disabled={saving}
                        className="w-full text-sm px-4 py-2 rounded-lg bg-nkz-accent-base hover:bg-nkz-accent-strong disabled:opacity-50 text-white font-semibold transition-colors"
                      >
                        {saving ? t('saving') : t(sensorMode === 'correct' ? 'sensorOp.confirmCorrect' : 'sensorOp.confirmRevoke')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* SIEX button */}
              {canSiex && (
                <div className="mt-4">
                  <button
                    id="siex-register-btn"
                    onClick={handleSiex}
                    disabled={siexSaving}
                    className="w-full text-sm bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-semibold py-2 rounded-lg transition-colors"
                  >
                    {siexSaving ? t('saving') : `📋 ${t(opType === 'spraying' ? 'siex.registerCue' : 'siex.register')}`}
                  </button>
                </div>
              )}
            </div>
          </div>

          {sensorConflict && (
            <div id="sensor-conflict-warning" className="mx-4 mb-4 space-y-2 rounded-lg border border-nkz-warning-strong bg-nkz-warning-soft p-3">
              <p className="text-sm text-nkz-warning-strong">
                {sensorConflict.waterPerHectare != null
                  ? t('sensorOp.duplicateOnComplete', { dose: sensorConflict.waterPerHectare })
                  : t('sensorOp.duplicateOnCompleteNoDose')}
              </p>
              <div className="flex gap-2">
                {duplicateChoices(isSensorManager).map(choice => (
                  <button
                    key={choice}
                    id={`sensor-overlap-${choice}-btn`}
                    onClick={() => handleComplete(choice)}
                    disabled={saving}
                    className="flex-1 text-sm px-3 py-2 rounded-lg border border-nkz-border text-nkz-text-primary hover:bg-nkz-surface-sunken disabled:opacity-50 transition-colors"
                  >
                    {t(choice === 'keep_both' ? 'sensorOp.keepBoth' : 'sensorOp.replaceSensor')}
                  </button>
                ))}
              </div>
            </div>
          )}

          {actionError && (
            <div className="mx-4 mb-4 p-2 bg-nkz-danger-soft rounded-lg text-xs text-nkz-danger-strong border border-nkz-danger-light">
              {actionError}
            </div>
          )}
          {seedRetry && (
            <div className="mx-4 mb-4 flex justify-end">
              <button
                id="operation-seed-retry-btn"
                onClick={() => void addTreatedSeed(seedRetry)}
                disabled={saving}
                className="text-sm px-4 py-2 rounded-lg bg-nkz-accent-base hover:bg-nkz-accent-strong disabled:opacity-50 text-white font-semibold transition-colors"
              >
                {t('seed.retry')}
              </button>
            </div>
          )}
        </div>

        {/* Footer of a planned operation: when it is planned, and the start */}
        {status === 'planned' && (
          <div className="flex items-center justify-end gap-2 p-4 border-t border-nkz-border">
            <p id="operation-planned-window" className="flex-1 text-xs text-nkz-text-muted">
              {planned.start
                ? t(planned.end ? 'planned.window' : 'planned.from', { start: planned.start, end: planned.end })
                : t('planned.noDate')}
            </p>
            <button
              onClick={onClose}
              className="text-sm px-4 py-2 rounded-lg border border-nkz-border text-nkz-text-muted hover:bg-nkz-bg-secondary transition-colors"
            >
              {t('close')}
            </button>
            <button
              id="operation-start-btn"
              onClick={() => void handleStart()}
              disabled={starting}
              className="text-sm px-4 py-2 rounded-lg bg-nkz-accent-base hover:bg-nkz-accent-strong disabled:opacity-50 text-white font-semibold transition-colors"
            >
              {starting ? t('planned.starting') : t('planned.start')}
            </button>
          </div>
        )}

        {/* Footer */}
        {canEdit && (
          <div className="flex items-center justify-end gap-2 p-4 border-t border-nkz-border">
            <label className="flex-1 text-xs text-nkz-text-muted">
              {t('form.completedOn')}
              <input
                id="operation-completed-on"
                type="date"
                value={completedOn}
                max={today}
                onChange={(e) => setCompletedOn(e.target.value)}
                className="mt-0.5 block rounded-md border border-nkz-border bg-nkz-bg px-2 py-1.5 text-sm text-nkz-text-primary focus:outline-none focus:ring-1 focus:ring-nkz-accent-base"
              />
            </label>
            <button
              onClick={onClose}
              className="text-sm px-4 py-2 rounded-lg border border-nkz-border text-nkz-text-muted hover:bg-nkz-bg-secondary transition-colors"
            >
              {t('cancel')}
            </button>
            {sprayMissing.length > 0 && (
              <span id="spray-missing" className="text-xs text-nkz-warning-strong">
                {t(masters.installed === true ? 'sprayLegal.missingWithCue' : 'sprayLegal.missing')}
              </span>
            )}
            <button
              id="operation-complete-btn"
              onClick={() => handleComplete()}
              disabled={saving || sprayMissing.length > 0 || (sprayEditable && (standing.loading || masters.loading))
                || (opType === 'sowing' && !seedReady(seed))}
              className="text-sm px-4 py-2 rounded-lg bg-nkz-accent-base hover:bg-nkz-accent-strong disabled:opacity-50 text-white font-semibold transition-colors"
            >
              {saving ? t('saving') : t('form.complete')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default OperationDetail;
