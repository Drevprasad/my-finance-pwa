// lib/csvImportMemory.ts
// localStorage memory helpers for the CSV import flow, extracted from
// components/CsvImport.tsx. Guards on SSR (typeof window). No React.

import type { RowOverride } from '@/lib/csvImportTypes';

/** localStorage memory of rows the user deliberately dismissed with ×. */
export const deletedMemoryKey = (accId: string): string => `csv_deleted:${accId}`;

export function loadDeletedMemory(accId: string): Set<string> {
  if (typeof window === 'undefined' || !accId) return new Set<string>();
  try {
    const raw = window.localStorage.getItem(deletedMemoryKey(accId));
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(parsed) ? new Set(parsed as string[]) : new Set<string>();
  } catch {
    return new Set<string>();
  }
}

export function saveDeletedMemory(accId: string, fingerprints: string[]): void {
  if (typeof window === 'undefined' || !accId || !fingerprints.length) return;
  try {
    const known = loadDeletedMemory(accId);
    for (const fp of fingerprints) known.add(fp);
    window.localStorage.setItem(deletedMemoryKey(accId), JSON.stringify([...known]));
  } catch {
    // Ignore quota / private-mode errors — memory stays empty for this session.
  }
}

export const getStorageKey = (accId: string, name: string): string =>
  `csv_overrides:${accId}:${name}`;

export function loadRowOverrides(accId: string, name: string): Record<string, RowOverride> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getStorageKey(accId, name));
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, RowOverride>;
  } catch {
    return {};
  }
}

export function saveRowOverride(
  accId: string,
  name: string,
  key: string,
  override: RowOverride,
): void {
  if (typeof window === 'undefined') return;
  try {
    const all = loadRowOverrides(accId, name);
    all[key] = { ...all[key], ...override };
    window.localStorage.setItem(getStorageKey(accId, name), JSON.stringify(all));
  } catch {
    // Ignore quota / private-mode errors — edits stay in memory for this session.
  }
}