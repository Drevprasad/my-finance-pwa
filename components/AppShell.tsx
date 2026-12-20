'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { getSupabase } from '@/lib/supabase';

const BASE_TABS = [
  { href: '/', label: 'Home', icon: '🏠' },
  { href: '/reports', label: 'Reports', icon: '📊' },
  { href: '/settings', label: 'Settings', icon: '⚙️' },
];

const DAD_TAB = { href: '/dad', label: 'Dad', icon: '👨' };
const IMPORT_TAB = { href: '/import', label: 'Import', icon: '📥' };
const INVESTMENTS_TAB = { href: '/investments', label: 'Investments', icon: '📈' };

export default function AppShell({
  title, subtitle, actions, children, wide = false, contentWidth = 'max-w-[1440px]',
}: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode; wide?: boolean; contentWidth?: string }) {
  const pathname = usePathname();
  const [showDad, setShowDad] = useState(false);
  const [email, setEmail] = useState<string | null>(null);

  // Show the Dad tab only when the current user is a lite viewer.
  useEffect(() => {
    let alive = true;
    const db = getSupabase();
    db.auth.getSession().then(async ({ data }) => {
      if (!alive || !data.session) return;
      setEmail(data.session.user.email ?? null);
      const { data: rows, error } = await db
        .from('lite_shares')
        .select('id')
        .eq('viewer_id', data.session.user.id)
        .limit(1);
      if (!alive || error) return;
      if (rows && rows.length > 0) setShowDad(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const TABS = showDad ? [...BASE_TABS, DAD_TAB] : BASE_TABS;
  // Owner wide-shell nav only: Home → Import → Reports → Investments → Dad →
  // Settings; the compact shell (/dad, /, /lite) keeps BASE_TABS unchanged.
  const WIDE_TABS = [
    BASE_TABS[0], // Home
    IMPORT_TAB,
    BASE_TABS[1], // Reports
    INVESTMENTS_TAB,
    ...(showDad ? [DAD_TAB] : []),
    BASE_TABS[2], // Settings
  ];

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, []);

  if (wide) {
    return (
      <div className="min-h-dvh bg-gray-900 text-gray-100" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        {/* Fixed left sidebar — replaces the top-bar nav on owner pages. */}
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-56 flex-col border-r border-slate-800/80 bg-gray-950 md:flex">
          <div className="px-5 pb-4 pt-5">
            <span className="text-lg font-bold tracking-tight text-white">My Finance</span>
          </div>
          <nav aria-label="Primary" className="flex-1 px-3">
            <ul className="flex flex-col gap-1">
              {WIDE_TABS.map(t => {
                const active = pathname === t.href;
                return (
                  <li key={t.href}>
                    <Link
                      href={t.href}
                      aria-current={active ? 'page' : undefined}
                      className={`flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-sm font-medium ${
                        active ? 'bg-blue-600 text-white' : 'text-gray-400 hover:bg-gray-800/60 hover:text-white'
                      }`}
                    >
                      <span aria-hidden>{t.icon}</span>
                      {t.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          {email ? (
            <div className="mt-auto border-t border-slate-800/80 px-4 py-3">
              <p className="truncate text-xs text-slate-400" title={email}>{email}</p>
            </div>
          ) : null}
        </aside>

        <div className="flex min-h-screen flex-col md:pl-56">
          <header className="sticky top-0 z-20 border-b border-slate-800/80 bg-gray-900/95 backdrop-blur">
            <div className={`mx-auto flex w-full ${contentWidth} items-center justify-between gap-4 px-6 py-3.5`}>
              <div className="min-w-0">
                <h1 className="truncate text-lg font-bold text-white sm:text-xl">{title}</h1>
                {subtitle ? <p className="truncate text-xs text-gray-400 sm:text-sm">{subtitle}</p> : null}
              </div>
              {actions ? <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{actions}</div> : null}
            </div>
          </header>

          <main className={`mx-auto w-full ${contentWidth} flex-1 px-6 py-6 pb-20 md:pb-6`}>
            {children}
          </main>
        </div>

        {/* Narrow-window fallback (<md): same bottom nav as the compact shell. */}
        <nav
          aria-label="Primary"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-800 bg-gray-950/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
        >
          <ul className="mx-auto flex w-full max-w-md">
            {WIDE_TABS.map(t => {
              const active = pathname === t.href;
              return (
                <li key={t.href} className="min-w-0 flex-1">
                  <Link
                    href={t.href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-14 flex-col items-center justify-center gap-0.5 whitespace-nowrap text-[10px] font-medium sm:text-[11px] ${
                      active ? 'text-blue-400' : 'text-gray-400'
                    }`}
                  >
                    <span aria-hidden className="text-lg leading-none">{t.icon}</span>
                    {t.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-gray-900 text-gray-100" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <header className="sticky top-0 z-30 border-b border-gray-800 bg-gray-900/95 backdrop-blur">
        <div className={`flex w-full flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between ${
          wide ? 'px-6' : 'mx-auto max-w-6xl px-4 sm:px-6'
        }`}>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-bold text-white sm:text-xl">{title}</h1>
            {subtitle ? <p className="truncate text-xs text-gray-400 sm:text-sm">{subtitle}</p> : null}
          </div>

          <nav aria-label="Primary" className="hidden sm:block">
            <ul className="flex items-center gap-1 rounded-lg border border-gray-800 bg-gray-950/60 p-1">
              {TABS.map(t => {
                const active = pathname === t.href;
                return (
                  <li key={t.href}>
                    <Link
                      href={t.href}
                      aria-current={active ? 'page' : undefined}
                      className={`inline-flex min-h-9 items-center gap-2 rounded-md px-3 text-sm font-medium ${
                        active ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      <span aria-hidden>{t.icon}</span>
                      {t.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>

          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      </header>

      <main className={`w-full py-4 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:py-6 sm:pb-8 ${
        wide ? 'px-6' : 'mx-auto max-w-6xl px-4 sm:px-6'
      }`}>
        {children}
      </main>

      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-800 bg-gray-950/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:hidden"
      >
        <ul className="mx-auto flex w-full max-w-md">
          {TABS.map(t => {
            const active = pathname === t.href;
            return (
              <li key={t.href} className="flex-1">
                <Link
                  href={t.href}
                  aria-current={active ? 'page' : undefined}
                  className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                    active ? 'text-blue-400' : 'text-gray-400'
                  }`}
                >
                  <span aria-hidden className="text-lg leading-none">{t.icon}</span>
                  {t.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
