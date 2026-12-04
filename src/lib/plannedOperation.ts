/** A planned operation: when it is planned for, and the start that turns it into work in progress. */

type Entity = Record<string, unknown>;

function instant(attr: unknown): string | null {
  const raw = attr && typeof attr === 'object' && 'value' in (attr as object) ? (attr as { value: unknown }).value : attr;
  const text = typeof raw === 'string' ? raw : (raw as { '@value'?: unknown } | null | undefined)?.['@value'];
  if (typeof text !== 'string' || !text) return null;
  return Number.isNaN(new Date(text).getTime()) ? null : text;
}

/** "YYYY-MM-DD HH:MM" of an instant in a time zone (the browser's when none is given). */
export function localStamp(iso: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

/** The planned start and end: route plans carry plannedStartAt/plannedEndAt, work orders plannedDate. */
export function plannedWindow(op: Entity, timeZone?: string): { start: string | null; end: string | null } {
  const start = instant(op.plannedStartAt) ?? instant(op.plannedDate);
  const end = instant(op.plannedEndAt);
  return {
    start: start ? localStamp(start, timeZone) : null,
    end: end && end !== start ? localStamp(end, timeZone) : null,
  };
}

/** The instant a card shows: when it happened, else when it is planned. */
export function cardInstant(op: Entity): string | null {
  return instant(op.startedAt) ?? instant(op.endedAt) ?? instant(op.plannedStartAt) ?? instant(op.plannedDate);
}

/** The start instant the API answered for POST /operations/{id}/start, or null. */
export function startedAtOf(answer: unknown): string | null {
  return instant((answer as { startedAt?: unknown } | null)?.startedAt);
}

/** The operation as it is once started: in progress, with the start instant the API wrote. */
export function asStarted<T extends Entity>(op: T, startedAt: string): T {
  return { ...op, status: { type: 'Property', value: 'incomplete' },
    startedAt: { type: 'Property', value: { '@type': 'DateTime', '@value': startedAt } } };
}

/** i18n key of a refused start: 403 is a role or state the API does not allow, anything else generic. */
export function startErrorKey(status: number): string {
  return status === 403 ? 'planned.error.forbidden' : 'planned.error.generic';
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** POST /operations/{id}/start: the start instant the API wrote, or the i18n key of the refusal. */
export async function startOperation(
  apiBase: string, operationId: string, fetchFn: Fetch = fetch, now: () => Date = () => new Date(),
): Promise<{ ok: true; startedAt: string } | { ok: false; errorKey: string }> {
  try {
    const resp = await fetchFn(`${apiBase}/operations/${encodeURIComponent(operationId)}/start`,
      { method: 'POST', credentials: 'include' });
    if (!resp.ok) return { ok: false, errorKey: startErrorKey(resp.status) };
    const answer = await resp.json().catch(() => null);
    return { ok: true, startedAt: startedAtOf(answer) ?? now().toISOString() };
  } catch {
    return { ok: false, errorKey: 'planned.error.generic' };
  }
}
