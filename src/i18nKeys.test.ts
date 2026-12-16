import { EFFICACY_VALUES } from './lib/sprayAssessment';
import { ERRORS } from './lib/sprayCorrection';
import { describe, expect, it, vi } from 'vitest';
vi.mock('@nekazari/sdk', () => ({ i18n: null }));
import { resources } from './i18n';
import { WOODY_EPPO } from './lib/woodySpecies';

const keys = (o: unknown, p = ''): string[] => Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
  v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]);

describe('record form strings', () => {
  const en = keys((resources.en as Record<string, unknown>).record).sort();
  for (const [lang, res] of Object.entries(resources)) {
    it(`${lang} has every record key of en, and retry`, () => {
      const r = res as Record<string, unknown>;
      expect(keys(r.record).sort()).toEqual(en);
      expect(typeof r.retry).toBe('string');
    });
  }
});

describe('plantation strings', () => {
  const en = keys((resources.en as Record<string, unknown>).plantation).sort();
  for (const [lang, res] of Object.entries(resources)) {
    it(`${lang} has every plantation key of en`, () => {
      expect(keys((res as Record<string, unknown>).plantation).sort()).toEqual(en);
    });
  }
});

describe('woody species names', () => {
  for (const [lang, res] of Object.entries(resources)) {
    it(`${lang} names every woody species`, () => {
      const names = ((res as Record<string, any>).plantation.speciesNames) as Record<string, string>;
      for (const code of WOODY_EPPO) expect(typeof names[code]).toBe('string');
    });
  }
});

describe('monitoring prompt strings', () => {
  const en = keys((resources.en as Record<string, unknown>).monitoring).sort();
  it('en has the monitoring keys', () => expect(en.length).toBeGreaterThan(5));
  for (const [lang, res] of Object.entries(resources)) {
    it(`${lang} has every monitoring key of en`, () => {
      expect(keys((res as Record<string, unknown>).monitoring).sort()).toEqual(en);
    });
  }
});

describe('spraying record strings', () => {
  const en = keys((resources.en as Record<string, unknown>).recordSpray).sort();
  it('en has the spraying record keys', () => expect(en.length).toBeGreaterThan(8));
  for (const lang of ['es']) {
    it(`${lang} has every spraying record key of en`, () => {
      const res = (resources as Record<string, unknown>)[lang] as Record<string, unknown>;
      expect(keys(res.recordSpray).sort()).toEqual(en);
    });
  }
});

describe('spraying summary strings', () => {
  const en = keys((resources.en as Record<string, unknown>).spraySummary).sort();
  it('en has the spraying summary keys', () => expect(en.length).toBe(13));
  for (const lang of ['es']) {
    it(`${lang} has every spraying summary key of en`, () => {
      const res = (resources as Record<string, unknown>)[lang] as Record<string, unknown>;
      expect(keys(res.spraySummary).sort()).toEqual(en);
    });
  }
});

describe('planned operation strings', () => {
  const en = keys((resources.en as Record<string, unknown>).planned).sort();
  it('en has the planned operation keys', () => expect(en.length).toBe(8));
  for (const lang of ['es']) {
    it(`${lang} has every planned operation key of en`, () => {
      const res = (resources as Record<string, unknown>)[lang] as Record<string, unknown>;
      expect(keys(res.planned).sort()).toEqual(en);
    });
  }
});

describe('spraying correction strings', () => {
  const en = keys((resources.en as Record<string, unknown>).sprayCorrection).sort();
  it('en has the correction keys', () => expect(en.length).toBe(44));
  for (const lang of ['es']) {
    it(`${lang} has every correction key of en`, () => {
      const res = (resources as Record<string, unknown>)[lang] as Record<string, unknown>;
      expect(keys(res.sprayCorrection).sort()).toEqual(en);
    });
  }
  it('every message the correction can show has an en string', () => {
    const outcomes = ['done.reregistered', 'done.verdictChanged', 'done.notRegistered', 'done.nothingToDo', 'done.retry',
      'done.cueRefused', 'done.notReloaded', 'cropStored', 'enclosuresStay', ...ERRORS.map((e) => `error.${e}`), 'reasonRequired', 'verdict.valido', 'verdict.no_valido', 'verdict.no_validado',
      'error.forbidden', 'error.invalid_operator', 'error.applicator_needs_master', 'error.not_a_completed_spraying',
      'error.record_withdrawn', 'error.record_in_submission', 'error.cue_unavailable', 'error.legacy_record_link',
      'error.applicator_not_in_master', 'error.record_mismatch', 'error.notLoaded', 'error.generic'];
    for (const k of outcomes) expect(en).toContain(k);
  });
});

describe('spraying assessment strings', () => {
  const { en, es } = resources as Record<string, any>;
  it('es has every key of en', () => expect(keys(es.sprayAssess).sort()).toEqual(keys(en.sprayAssess).sort()));
  it('every grade and outcome has a string', () => {
    for (const k of [...EFFICACY_VALUES.map((v) => `value.${v}`), ...['reregistered', 'notRegistered', 'nothingToDo', 'retry', 'cueRefused'].map((v) => `done.${v}`)]) {
      expect(keys(en.sprayAssess)).toContain(k);
    }
  });
});

describe('parcel and table strings', () => {
  for (const group of ['parcel', 'table'] as const) {
    it(`es has every ${group} key of en`, () => {
      const { en, es } = resources as Record<string, any>;
      expect(keys(es[group]).sort()).toEqual(keys(en[group]).sort());
    });
  }
});

describe('treated seed strings', () => {
  const en = keys((resources.en as Record<string, unknown>).seed).sort();
  it('en has the treated seed keys', () => expect(en.length).toBeGreaterThan(15));
  it('es has every treated seed key of en', () => {
    const spanish = (resources as Record<string, Record<string, unknown>>)['es'];
    expect(keys(spanish.seed).sort()).toEqual(en);
  });
});

describe('every string the code asks for by its whole key', () => {
  const sources = import.meta.glob('./**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
  const asked = new Set(Object.entries(sources).filter(([file]) => !/\.test\.tsx?$/.test(file))
    // t('key') and t(condition ? 'one.key' : 'other.key')
    .flatMap(([, text]) => [...text.matchAll(/\bt\(\s*'([\w.]+)'|\bt\([^'()]*\?\s*'([\w.]+)'\s*:\s*'([\w.]+)'|\bt\(\w+ === '\w+' \? '([\w.]+)' : '([\w.]+)'/g)]
      .flatMap((m) => m.slice(1).filter((k): k is string => !!k))));
  it('finds the ones chosen by a condition', () => expect(asked).toContain('sensorOp.replaceSensor'));
  it('finds the keys', () => expect(asked.size).toBeGreaterThan(200));
  for (const lang of ['en', 'es']) {
    it(`has it in ${lang}`, () => {
      const known = new Set(keys((resources as Record<string, unknown>)[lang]));
      expect([...asked].filter((k) => !known.has(k) && !known.has(`${k}_one`)).sort()).toEqual([]);
    });
  }
});
