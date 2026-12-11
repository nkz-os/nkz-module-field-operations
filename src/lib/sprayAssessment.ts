/** Efficacy and remarks of a spraying (RD 1311/2012 annex III I.B). The three grades are NKZ's own scale. */

export const EFFICACY_VALUES = ['good', 'fair', 'poor'] as const;
export const NOTES_MAX = 500;

/** A stored efficacy in the user's language; a free text of before, as it is. */
export function efficacyText(value: string | null, t: (key: string) => string): string | null {
  return value && (EFFICACY_VALUES as readonly string[]).includes(value) ? t(`sprayAssess.value.${value}`) : value;
}

export function sprayAssessmentUrl(apiBase: string, operationId: string): string {
  return `${apiBase}/cue/operations/${encodeURIComponent(operationId)}/spray-assessment`;
}
