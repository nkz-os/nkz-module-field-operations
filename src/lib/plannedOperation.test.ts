import { describe, expect, it } from 'vitest';
import { asStarted, cardInstant, localStamp, plannedWindow, startedAtOf, startErrorKey, startOperation } from './plannedOperation';

const route = {
  id: 'urn:ngsi-ld:AgriParcelOperation:acme:r1', status: { value: 'planned' },
  plannedStartAt: { value: '2026-12-05T07:00:00Z' }, plannedEndAt: { value: '2026-12-05T11:30:00Z' },
};

describe('plannedWindow', () => {
  it('route plans: start and end in the zone', () => {
    expect(plannedWindow(route, 'Europe/Madrid')).toEqual({ start: '2026-12-05 08:00', end: '2026-12-05 12:30' });
  });
  it('work orders: plannedDate as {@value}, no end', () => {
    expect(plannedWindow({ plannedDate: { value: { '@type': 'DateTime', '@value': '2026-12-07T09:00:00Z' } } }, 'UTC'))
      .toEqual({ start: '2026-12-07 09:00', end: null });
  });
  it('an end equal to the start is not repeated; nothing planned is null', () => {
    expect(plannedWindow({ plannedStartAt: { value: '2026-12-05T07:00:00Z' }, plannedEndAt: { value: '2026-12-05T07:00:00Z' } }, 'UTC'))
      .toEqual({ start: '2026-12-05 07:00', end: null });
    expect(plannedWindow({}, 'UTC')).toEqual({ start: null, end: null });
    expect(plannedWindow({ plannedStartAt: { value: 'not a date' } }, 'UTC')).toEqual({ start: null, end: null });
  });
});

describe('cardInstant', () => {
  it('what happened first, then what is planned', () => {
    expect(cardInstant({ startedAt: { value: '2026-12-01T08:00:00Z' }, plannedStartAt: { value: '2026-12-05T07:00:00Z' } }))
      .toBe('2026-12-01T08:00:00Z');
    expect(cardInstant(route)).toBe('2026-12-05T07:00:00Z');
    expect(cardInstant({})).toBeNull();
  });
});

describe('start', () => {
  const answer = { status: { value: 'incomplete' }, startedAt: { value: { '@type': 'DateTime', '@value': '2026-12-04T19:05:00+00:00' } } };
  const fake = (status: number, body: unknown = answer) => async (url: string, init?: RequestInit) => {
    calls.push([url, init?.method]);
    return new Response(JSON.stringify(body), { status });
  };
  let calls: [string, string | undefined][] = [];

  it('posts to the start route of that operation and takes the start the API wrote', async () => {
    calls = [];
    const r = await startOperation('https://api.example/x', route.id, fake(200));
    expect(calls).toEqual([[`https://api.example/x/operations/${encodeURIComponent(route.id)}/start`, 'POST']]);
    expect(r).toEqual({ ok: true, startedAt: '2026-12-04T19:05:00+00:00' });
  });
  it('an answer without the start takes now', async () => {
    const r = await startOperation('b', 'id', fake(200, {}), () => new Date('2026-12-04T20:00:00Z'));
    expect(r).toEqual({ ok: true, startedAt: '2026-12-04T20:00:00.000Z' });
  });
  it('403 is a role or state refusal; other failures are generic', async () => {
    expect(await startOperation('b', 'id', fake(403))).toEqual({ ok: false, errorKey: 'planned.error.forbidden' });
    expect(await startOperation('b', 'id', fake(500))).toEqual({ ok: false, errorKey: 'planned.error.generic' });
    const down = async () => { throw new Error('network'); };
    expect(await startOperation('b', 'id', down)).toEqual({ ok: false, errorKey: 'planned.error.generic' });
    expect(startErrorKey(404)).toBe('planned.error.generic');
  });
  it('reads the start of an answer, and marks the operation in progress', () => {
    expect(startedAtOf(answer)).toBe('2026-12-04T19:05:00+00:00');
    expect(startedAtOf(null)).toBeNull();
    const started = asStarted(route, '2026-12-04T19:05:00Z') as Record<string, any>;
    expect(started.status.value).toBe('incomplete');
    expect(started.startedAt.value['@value']).toBe('2026-12-04T19:05:00Z');
    expect(started.plannedStartAt).toEqual(route.plannedStartAt);
  });
  it('localStamp is the zone wall clock', () => {
    expect(localStamp('2026-07-01T22:30:00Z', 'Europe/Madrid')).toBe('2026-07-02 00:30');
  });
});
