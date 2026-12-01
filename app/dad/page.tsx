'use client';

import { useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import LiteDashboardLive from '@/components/lite/LiteDashboardLive';
import { Banner, Card, btn } from '@/components/ui';
import { getSupabase } from '@/lib/supabase';
import type { LiteShareRow } from '@/lib/lite/types';

export default function DadPage() {
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoaded(false);
    setError(null);
    setOwnerId(null);

    async function load() {
      let db: ReturnType<typeof getSupabase>;
      try {
        db = getSupabase();
      } catch (e) {
        if (alive) {
          setError(e instanceof Error ? e.message : String(e));
          setLoaded(true);
        }
        return;
      }

      try {
        const { data: userData, error: authError } = await db.auth.getUser();
        if (!alive) return;
        if (authError || !userData.user) {
          setError(authError?.message ?? 'Please sign in to view shared accounts.');
          setLoaded(true);
          return;
        }

        const { data: rows, error: queryError } = await db
          .from('lite_shares')
          .select('id, owner_id, viewer_id, role, created_at')
          .eq('viewer_id', userData.user.id)
          .order('created_at', { ascending: false })
          .limit(1);

        if (!alive) return;
        if (queryError) {
          setError(queryError.message);
          setLoaded(true);
          return;
        }

        const share = (rows as LiteShareRow[] | null)?.[0];
        setOwnerId(share?.owner_id ?? null);
        setLoaded(true);
      } catch (e) {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoaded(true);
      }
    }

    void load();

    return () => {
      alive = false;
    };
  }, [retryNonce]);

  async function signOut() {
    if (busy) return;
    setBusy(true);
    try {
      const { error: err } = await getSupabase().auth.signOut();
      if (err) {
        setBusy(false);
        setError(err.message);
        return;
      }
      window.location.reload();
    } catch {
      setBusy(false);
      setError('Could not sign out. Please try again.');
    }
  }

  const retry = () => setRetryNonce((n) => n + 1);

  return (
    <AppShell
      title="Dad's Expenses (Read-Only)"
      subtitle="Shared account"
      actions={
        <button
          className={btn('neutral')}
          onClick={signOut}
          disabled={busy}
        >
          {busy ? 'Signing out…' : 'Sign out'}
        </button>
      }
    >
      {error ? (
        <div className="space-y-3">
          <Banner kind="error">{error}</Banner>
          <button className={btn('neutral')} onClick={retry}>
            Try again
          </button>
        </div>
      ) : !loaded ? (
        <Card>
          <p className="text-sm text-gray-400" role="status">Loading shared accounts…</p>
        </Card>
      ) : !ownerId ? (
        <Card>
          <p className="text-sm text-gray-400">
            No shared accounts yet. Ask an owner to share their expenses with you to see them here.
          </p>
        </Card>
      ) : (
        <LiteDashboardLive ownerId={ownerId} readOnly={true} title="Dad's Expenses (Read-Only)" />
      )}
    </AppShell>
  );
}
