/**
 * POST /api/holdings/sync-sgb — LOCAL-DEV-ONLY SGB price sync.
 *
 * Drives the owner's local Python scraper
 * (`scripts/sync_sgb.py --apply` in this repo, run with the portfolio-rebalancer venv, which reads
 * SGB LTP/prev-close from a Chrome instance exposing CDP on port 9222) and
 * reports its stdout/stderr back to the SGBs tab.
 *
 * Hard guards:
 *  - refuses to run unless NODE_ENV === 'development' — Chrome CDP is
 *    not available on Vercel, so production deployments get a 403 and use the
 *    manual PATCH /api/holdings/sgb-price flow instead.
 *  - Origin header must be a localhost/same-origin caller (CSRF guard for the
 *    local scraper); a missing or foreign Origin gets a 403.
 *  - caller must present a valid Supabase session JWT (`Authorization: Bearer`),
 *    verified per-request via supabase.auth.getUser (same pattern as the
 *    investments benchmark route).
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';

export const runtime = 'nodejs';

const execFileAsync = promisify(execFile);

const SGB_SCRIPT_TIMEOUT_MS = 45_000;

export interface SyncSgbResult {
  ok: boolean;
  /** Combined stdout/stderr from the script (success path only). */
  output?: string;
  error?: string;
}

/** Failure hint when the scraper couldn't reach Chrome DevTools Protocol. */
function cdpHint(combined: string): string | null {
  const lower = combined.toLowerCase();
  if (
    lower.includes('9222') ||
    lower.includes('devtools') ||
    lower.includes('cdp') ||
    lower.includes('connectionrefused') ||
    lower.includes('econnrefused') ||
    lower.includes('cannot connect')
  ) {
    return 'Chrome CDP on port 9222 does not appear to be running. Start Chrome with --remote-debugging-port=9222, then retry.';
  }
  return null;
}

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (process.env.NODE_ENV !== 'development') {
    return NextResponse.json(
      {
        error:
          'Local Chrome CDP sync is only available in local dev. Use Manual Update on Vercel.',
      },
      { status: 403 },
    );
  }

  // Origin guard: only localhost/same-origin callers may drive the local scraper.
  const origin = request.headers.get('origin');
  if (origin === null) {
    return NextResponse.json({ error: 'missing Origin header' }, { status: 403 });
  }
  let originHost: string;
  try {
    originHost = new URL(origin).hostname;
  } catch {
    return NextResponse.json({ error: 'invalid Origin header' }, { status: 403 });
  }
  if (!LOCALHOST_HOSTNAMES.has(originHost)) {
    return NextResponse.json({ error: 'Origin is not a localhost caller' }, { status: 403 });
  }

  // Auth guard: verified Supabase session required (same pattern as the benchmark route).
  const authHeader = request.headers.get('authorization') ?? '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return NextResponse.json({ error: 'missing bearer token' }, { status: 401 });
  }
  const jwt = authHeader.slice(7).trim();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) {
    return NextResponse.json({ error: 'supabase env missing' }, { status: 500 });
  }
  const sb = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await sb.auth.getUser(jwt);
  if (authError || !authData.user) {
    return NextResponse.json({ error: 'invalid session' }, { status: 401 });
  }

  const pythonBin =
    process.env.SGB_PYTHON_BIN?.trim() ||
    path.join(homedir(), 'projects/portfolio-rebalancer/backend/.venv/bin/python');
  const scriptPath = path.join(process.cwd(), 'scripts', 'sync_sgb.py');

  if (!existsSync(pythonBin)) {
    return NextResponse.json(
      { error: `Python interpreter not found at ${pythonBin}. Set SGB_PYTHON_BIN to override.` },
      { status: 500 },
    );
  }
  if (!existsSync(scriptPath)) {
    return NextResponse.json(
      { error: `Sync script not found at ${scriptPath}.` },
      { status: 500 },
    );
  }

  try {
    const { stdout, stderr } = await execFileAsync(pythonBin, [scriptPath, '--apply'], {
      cwd: process.cwd(),
      timeout: SGB_SCRIPT_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    const output = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
    return NextResponse.json({ ok: true, output } satisfies SyncSgbResult);
  } catch (err) {
    const e = err as {
      killed?: boolean;
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    const combined = [e.stdout?.trim(), e.stderr?.trim(), e.message ?? '']
      .filter(Boolean)
      .join('\n')
      .trim();
    let message: string;
    if (e.killed) {
      message = `SGB sync timed out after ${SGB_SCRIPT_TIMEOUT_MS / 1000}s.`;
    } else {
      const hint = cdpHint(combined);
      message = hint
        ? `${hint}${combined ? `\n\nScript output:\n${combined}` : ''}`
        : `SGB sync failed (exit ${String(e.code ?? '?')}).\n\nScript output:\n${combined || 'no output'}`;
    }
    return NextResponse.json({ ok: false, error: message } satisfies SyncSgbResult, { status: 500 });
  }
}