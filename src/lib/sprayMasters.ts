/** The application equipment and applicators a spraying names (CUE masters, GET /equipos-roma and /aplicadores-ropo). */

export interface SprayEquipment {
  /** Stored in the operation's `machine` as `[{ idmachine }]`: the ROMA number or another identifier. */
  idmachine: string;
  nombre: string;
  /** null when the master has no next inspection date. */
  iteaf_vigente: boolean | null;
}

export interface SprayApplicator {
  /** Opaque reference built by CUE; stored as the operation's `hasOperator` Relationship. */
  ref: string;
  nombre: string;
  numero_carne_ropo: string;
  carne_vigente: boolean | null;
}

export interface SprayMasters {
  equipment: SprayEquipment[];
  applicators: SprayApplicator[];
  loading: boolean;
  error: boolean;
  /** Whether the platform says the tenant has CUE; null when it could not be told (never read as "no"). */
  installed: boolean | null;
  /** Read again, after adding an applicator in CUE. */
  reload?: () => void;
}

/** What a tenant with CUE is asked for besides the register fields. */
export interface CueRequired { target: boolean; hasOperator: boolean }

/**
 * Pest and applicator are compulsory on the web form where the tenant has CUE (owner decision 2026-12-15); the API
 * takes a spraying without them. An applicator list that could not be read does not stop the record, an empty one does.
 * Without CUE, or when that could not be told, the form asks for what it always did.
 */
export function cueRequired(m: SprayMasters | undefined): CueRequired {
  const has = m?.installed === true;
  return { target: has, hasOperator: has && !m.error };
}

const text = (raw: unknown): string => (typeof raw === 'string' ? raw.trim() : '');
const flag = (raw: unknown): boolean | null => (typeof raw === 'boolean' ? raw : null);

export function equipmentFrom(body: unknown): SprayEquipment[] {
  if (!Array.isArray(body)) throw new Error('equipment list is not a list');
  return body.flatMap((r) => {
    const idmachine = text(r?.numero_roma);
    return idmachine ? [{ idmachine, nombre: text(r?.nombre), iteaf_vigente: flag(r?.iteaf_vigente) }] : [];
  });
}

export function applicatorsFrom(body: unknown): SprayApplicator[] {
  if (!Array.isArray(body)) throw new Error('applicator list is not a list');
  return body.flatMap((r) => {
    // Only what the form shows: the master's other personal data (NIF) is never kept.
    const ref = text(r?.ref);
    return ref
      ? [{ ref, nombre: text(r?.nombre), numero_carne_ropo: text(r?.numero_carne_ropo), carne_vigente: flag(r?.carne_vigente) }]
      : [];
  });
}

/** "Name (card)", or whichever of the two is known. */
export function applicatorLabel(a: SprayApplicator): string {
  if (a.nombre && a.numero_carne_ropo) return `${a.nombre} (${a.numero_carne_ropo})`;
  return a.nombre || a.numero_carne_ropo || a.ref;
}

/** "Identifier — name", or the identifier alone. */
export function equipmentLabel(e: SprayEquipment): string {
  return e.nombre ? `${e.idmachine} — ${e.nombre}` : e.idmachine;
}

/**
 * The equipment identifier stored on an operation: `machine` as written (a list of objects) or as the
 * broker returns a one-item list (the bare object); '' when none.
 */
export function storedMachine(raw: unknown): string {
  let v: unknown = raw;
  if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in (v as object)) v = (v as { value: unknown }).value;
  if (typeof v === 'string') return v.trim();  // a bare identifier
  const first = Array.isArray(v) ? v[0] : v;
  if (!first || typeof first !== 'object') return '';
  const o = first as { idmachine?: unknown; id?: unknown };
  return text(o.idmachine) || text(o.id);
}

/** The applicator reference stored on an operation (`hasOperator`); '' when none. */
export function storedOperator(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (raw && typeof raw === 'object') return text((raw as { object?: unknown }).object);
  return '';
}
