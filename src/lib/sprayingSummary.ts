/** What a completed spraying shows read-only: the register fields as stored on the operation. */

type Entity = Record<string, unknown>;

import { storedMachine, storedOperator } from './sprayMasters';

const NKZ_IRI = 'https://nkz-os.org/ns/';

/** The value of an attribute under its short name, its nkz: name or its full IRI (terms outside the @context). */
export function attr(op: Entity, name: string): unknown {
  for (const key of [name, `nkz:${name}`, `${NKZ_IRI}${name}`]) {
    const raw = op[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      const o = raw as { value?: unknown; object?: unknown };
      if ('object' in o) return o.object;
      if ('value' in o) return o.value;
    }
    return raw;
  }
  return undefined;
}

export function text(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'object') {
    const v = (raw as { '@value'?: unknown })['@value'];
    return v === undefined || v === null ? null : String(v).trim() || null;
  }
  const s = String(raw).trim();
  return s || null;
}

/** HH:MM of an instant in a time zone (the browser's when none is given); null when not a date. */
export function clockTime(iso: string, timeZone?: string): string | null {
  const moment = new Date(iso);
  if (Number.isNaN(moment.getTime())) return null;
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(moment);
  } catch {
    return null;
  }
}

export interface SprayingSummary {
  product: string | null;
  registry: string | null;
  dose: string | null;
  treatedAreaHa: string | null;
  target: string | null;
  /** Only when the user gave the start time (timeSource "user"); a default stamp is not a start time. */
  startTime: string | null;
  bbch: string | null;
  cropId: string | null;
  /** Application equipment identifier (`machine`). */
  equipment: string | null;
  /** Applicator reference (`hasOperator`); its name comes from the CUE master. */
  operatorRef: string | null;
  efficacy: string | null;
  notes: string | null;
}

export function sprayingSummary(op: Entity, timeZone?: string): SprayingSummary {
  const rate = text(attr(op, 'productRate'));
  const unit = text(attr(op, 'productRateUnit'));
  const started = text(attr(op, 'startedAt'));
  const userTime = text(attr(op, 'timeSource')) === 'user';
  const area = text(attr(op, 'treatedAreaHa'));
  const stage = text(attr(op, 'phenologicalStage'));
  return {
    product: text(attr(op, 'productName')),
    registry: text(attr(op, 'productRegistryRef')),
    dose: rate ? [rate, unit].filter(Boolean).join(' ') : null,
    treatedAreaHa: area ? `${area} ha` : null,
    target: text(attr(op, 'target')),
    startTime: userTime && started ? clockTime(started, timeZone) : null,
    bbch: stage && /^\d{1,2}$/.test(stage) ? stage.padStart(2, '0') : null,
    cropId: text(attr(op, 'hasAgriCrop')),
    equipment: storedMachine(attr(op, 'machine')) || null,
    operatorRef: storedOperator(attr(op, 'hasOperator')) || null,
    efficacy: text(attr(op, 'efficacy')),
    notes: text(attr(op, 'notes')),
  };
}
