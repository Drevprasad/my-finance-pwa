/**
 * PATCH /api/holdings/sgb-price — manual SGB price update.
 *
 * Works on Vercel AND local dev (no Chrome CDP needed): the SGBs tab modal
 * posts the owner-supplied LTP / prev close / date for one holding row.
 *
 * Auth: the caller's Supabase JWT is passed as `Authorization: Bearer <jwt>`
 * and used to build a per-request client, so the write is RLS-enforced as the
 * signed-in user (same pattern as /api/holdings/refresh).
 *
 * NOTE: writes price_source = 'manual'. The repo migrations only allow
 * ('vr_snapshot','amfi','yahoo','npsnav') on investment_holdings.price_source
 * CHECK — if the deployed constraint wasn't widened out-of-band, Postgres
 * rejects the update and its message is surfaced to the caller. Widening the
 * CHECK is a schema change and needs explicit owner approval (not done here).
 */
import { createClient } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';

export const runtime = 'nodejs';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isPositiveFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  const authHeader = request.headers.get('authorization') ?? '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return NextResponse.json({ error: 'missing bearer token' }, { status: 401 });
  }
  const jwt = authHeader.slice(7).trim();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return NextResponse.json({ error: 'supabase env missing' }, { status: 500 });
  }

  // Per-request client carrying the caller's JWT -> RLS applies to the caller.
  const sb = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: authData, error: authError } = await sb.auth.getUser(jwt);
  if (authError || !authData.user) {
    return NextResponse.json({ error: 'invalid session' }, { status: 401 });
  }

  let body: { id?: unknown; price_inr?: unknown; prev_close_inr?: unknown; price_as_of?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const { id, price_inr, prev_close_inr, price_as_of } = body;
  if (!Number.isInteger(id) || (id as number) <= 0) {
    return NextResponse.json({ error: 'id must be a positive integer' }, { status: 400 });
  }
  if (!isPositiveFiniteNumber(price_inr)) {
    return NextResponse.json({ error: 'price_inr must be a positive number' }, { status: 400 });
  }
  if (!isPositiveFiniteNumber(prev_close_inr)) {
    return NextResponse.json({ error: 'prev_close_inr must be a positive number' }, { status: 400 });
  }
  if (typeof price_as_of !== 'string' || !ISO_DATE_RE.test(price_as_of)) {
    return NextResponse.json({ error: 'price_as_of must be a YYYY-MM-DD date' }, { status: 400 });
  }
  // Reject calendar-invalid dates like 2026-02-31 (Date round-trip check).
  const parsed = new Date(`${price_as_of}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== price_as_of) {
    return NextResponse.json({ error: 'price_as_of is not a real calendar date' }, { status: 400 });
  }

  const { error } = await sb
    .from('investment_holdings')
    .update({
      price_minor: Math.round(price_inr * 100),
      prev_close_minor: Math.round(prev_close_inr * 100),
      price_as_of,
      price_source: 'manual',
      updated_at: new Date().toISOString(),
    })
    .eq('id', id);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}