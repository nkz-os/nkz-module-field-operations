// Why CUE refused to register an operation in SIEX, as a translation key.

/** Refusal codes CUE answers with (status 400/404/409/410/422). */
export const SIEX_REFUSALS = [
  'treatment_not_valid',
  'record_withdrawn',
  'record_in_submission',
  'operation_not_completed',
  'operation_type_mismatch',
  'one_product_per_operation',
  'rate_not_a_number',
  'operation_date_missing',
  'parcel_not_found',
  'aplicador_not_found',
] as const;

/** Translation key for a failed `registrar-siex` call; generic when the reason is unknown. */
export function siexRefusalKey(body: unknown, status?: number): string {
  if (status === 403) return 'siex.refused.forbidden';
  const detail = body && typeof body === 'object' ? (body as Record<string, unknown>).detail : undefined;
  const code = detail && typeof detail === 'object' ? (detail as Record<string, unknown>).error : undefined;
  if (typeof code === 'string' && (SIEX_REFUSALS as readonly string[]).includes(code)) {
    return `siex.refused.${code}`;
  }
  return 'siex.refused.generic';
}

/** The web route that registers an operation in CUE; the backend serves it under its cue bridge (`/cue`). */
export function siexRegisterUrl(apiBase: string, operationId: string): string {
  return `${apiBase}/cue/operations/${encodeURIComponent(operationId)}/registrar-siex`;
}
