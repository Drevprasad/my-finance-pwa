'use client';

import AppShell from '@/components/AppShell';
import dynamic from 'next/dynamic';

// Heavy import panel (lib/csv.ts + components/csv-import/*): this route is the
// only place it loads, so the dynamic import keeps it out of the dashboard bundle.
const CsvImport = dynamic(() => import('@/components/CsvImport'), { ssr: false });

export default function Import() {
  return (
    <AppShell
      wide
      contentWidth="w-full"
      title="Import"
      subtitle="Load a bank or card statement (.csv, .xls, .xlsx) and review it before committing"
    >
      <CsvImport />
    </AppShell>
  );
}