/**
 * Tax-profile persistence (Phase 2B): load/save the per-(owner, FY) row in
 * public.tax_profiles (migration 20261230_tax_profiles.sql). All money stays
 * integer paise inside `data`; the `age_group` / `input_mode` columns mirror
 * the payload so the table stays queryable without digging into JSONB.
 *
 * Graceful degradation is the contract: a missing table (migration not yet
 * applied) or a missing row yields empty defaults plus a human-readable
 * `error` note — callers render, they never crash. RLS is owner-only
 * (user_id = auth.uid()), so the caller must pass the signed-in user's id.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { isAgeGroup, type AgeGroup } from './rules';
import type { TaxProfileData } from './taxProfileCalc';

/** The mutable columns of one tax_profiles row (id / updated_at are server-side). */
export interface TaxProfilePayload {
  ageGroup: AgeGroup;
  data: TaxProfileData;
}

/** Result of a load: defaults + whether a stored row actually existed. */
export interface LoadedTaxProfile {
  ageGroup: AgeGroup;
  data: TaxProfileData;
  /** True when a stored row was found; false → fresh empty defaults. */
  exists: boolean;
  /** Human-readable problem (e.g. table missing), null on a clean load. */
  error: string | null;
}

/** Fresh all-zero profile — the graceful default for missing table/row. */
export function emptyTaxProfile(): TaxProfileData {
  return {
    inputMode: 'payslip',
    deductions: {
      sec80CMinor: 0,
      sec80DMinor: 0,
      sec80CCD1BMinor: 0,
      sec80TTAMinor: 0,
      sec80TTBMinor: 0,
      sec24bMinor: 0,
    },
    otherIncome: {
      interestIncomeMinor: 0,
      fdInterestMinor: 0,
      sgbInterestMinor: 0,
      otherIncomeMinor: 0,
    },
    taxesPaid: { tdsMinor: 0, otherTdsMinor: 0, advanceTaxMinor: 0 },
  };
}

/** Coerce an arbitrary JSONB value to a finite integer (paise), else 0. */
function minor(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;
}

/** Clamp a coerced integer into [min, max]. */
function clampMinor(value: unknown, min: number, max: number): number {
  return Math.min(max, Math.max(min, minor(value)));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/** Normalise one section of the payload over its empty defaults. */
function normalizeSection<T extends object>(raw: unknown, defaults: T): T {
  // Interfaces (DeductionInputs etc.) lack index signatures, so the generic
  // flows through deliberate casts; runtime behaviour is unchanged.
  const rec: Record<string, number | undefined> = {
    ...(defaults as unknown as Record<string, number | undefined>),
  };
  const src = asRecord(raw);
  if (src !== null) {
    for (const key of Object.keys(defaults)) {
      if (key in src) rec[key] = minor(src[key]);
    }
  }
  return rec as unknown as T;
}

/** Normalise the optional payslip block (monthsElapsed clamped 0–12). */
function normalizePayslip(raw: unknown): TaxProfileData['payslip'] {
  const src = asRecord(raw);
  if (src === null) return undefined;
  return {
    monthsElapsed: clampMinor(src.monthsElapsed, 0, 12),
    grossSalaryYtdMinor: minor(src.grossSalaryYtdMinor),
    grossSalaryMonthlyMinor: minor(src.grossSalaryMonthlyMinor),
    basicYtdMinor: minor(src.basicYtdMinor),
    basicMonthlyMinor: minor(src.basicMonthlyMinor),
    employerNpsYtdMinor: minor(src.employerNpsYtdMinor),
    employerNpsMonthlyMinor: minor(src.employerNpsMonthlyMinor),
    profTaxYtdMinor: minor(src.profTaxYtdMinor),
    profTaxMonthlyMinor: minor(src.profTaxMonthlyMinor),
    tdsYtdMinor: minor(src.tdsYtdMinor),
    tdsMonthlyMinor: minor(src.tdsMonthlyMinor),
  };
}

/** Normalise the optional Form 16 block. */
function normalizeForm16(raw: unknown): TaxProfileData['form16'] {
  const src = asRecord(raw);
  if (src === null) return undefined;
  return {
    grossSalaryMinor: minor(src.grossSalaryMinor),
    exemptAllowancesMinor: minor(src.exemptAllowancesMinor),
    basicMinor: minor(src.basicMinor),
    employerNpsMinor: minor(src.employerNpsMinor),
    profTaxMinor: minor(src.profTaxMinor),
    tdsMinor: minor(src.tdsMinor),
  };
}

/** Coerce arbitrary stored JSONB into a valid TaxProfileData (defaults-safe). */
function normalizeProfileData(raw: unknown, inputModeColumn: unknown): TaxProfileData {
  const base = emptyTaxProfile();
  const src = asRecord(raw);
  if (src === null) return base;
  const inputMode = src.inputMode === 'form16' || inputModeColumn === 'form16' ? 'form16' : 'payslip';
  const deductions = normalizeSection(src.deductions, base.deductions);
  const otherIncome = normalizeSection(src.otherIncome, base.otherIncome);
  const taxesPaid = normalizeSection(src.taxesPaid, base.taxesPaid);
  return {
    inputMode,
    payslip: normalizePayslip(src.payslip),
    form16: normalizeForm16(src.form16),
    deductions,
    otherIncome,
    taxesPaid,
  };
}

/**
 * Load one (owner, FY) profile. Never throws: a missing table/row or an RLS
 * hiccup resolves to empty defaults with `error` set to the database message.
 */
export async function loadTaxProfile(
  supabase: SupabaseClient,
  userId: string,
  owner: string,
  fy: string,
): Promise<LoadedTaxProfile> {
  const fallback: LoadedTaxProfile = {
    ageGroup: 'below_60',
    data: emptyTaxProfile(),
    exists: false,
    error: null,
  };
  const { data: row, error } = await supabase
    .from('tax_profiles')
    .select('age_group, input_mode, data')
    .eq('user_id', userId)
    .eq('portfolio_owner', owner)
    .eq('fy', fy)
    .maybeSingle();
  if (error !== null) return { ...fallback, error: error.message };
  if (row === null) return fallback;
  const typed = row as { age_group?: unknown; input_mode?: unknown; data?: unknown };
  return {
    ageGroup: isAgeGroup(typed.age_group) ? typed.age_group : 'below_60',
    data: normalizeProfileData(typed.data, typed.input_mode),
    exists: true,
    error: null,
  };
}

/**
 * Upsert one (owner, FY) profile on the unique(user_id, portfolio_owner, fy)
 * key. Resolves `{ ok: false, error }` instead of throwing (e.g. migration
 * not applied yet) so the UI can surface a banner.
 */
export async function saveTaxProfile(
  supabase: SupabaseClient,
  userId: string,
  owner: string,
  fy: string,
  payload: TaxProfilePayload,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await supabase
    .from('tax_profiles')
    .upsert(
      {
        user_id: userId,
        portfolio_owner: owner,
        fy,
        age_group: payload.ageGroup,
        input_mode: payload.data.inputMode,
        data: payload.data,
      },
      { onConflict: 'user_id,portfolio_owner,fy' },
    );
  if (error !== null) return { ok: false, error: error.message };
  return { ok: true };
}

/**
 * Delete one (owner, FY) profile row. Resolves `{ ok: false, error }` instead
 * of throwing so the UI can surface a banner on failure (missing table, RLS).
 */
export async function deleteTaxProfile(
  supabase: SupabaseClient,
  userId: string,
  owner: string,
  fy: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await supabase
    .from('tax_profiles')
    .delete()
    .eq('user_id', userId)
    .eq('portfolio_owner', owner)
    .eq('fy', fy);
  if (error !== null) return { ok: false, error: error.message };
  return { ok: true };
}
