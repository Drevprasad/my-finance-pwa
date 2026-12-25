/**
 * POST /api/holdings/sync-sgb — LOCAL-DEV-ONLY SGB price sync.
 *
 * Drives the owner's local Python scraper
 * (`scripts/sync_sgb.py --apply` in this repo, run with the portfolio-rebalancer venv, which reads
 * SGB LTP/prev-close from a Chrome instance exposing CDP on port 9222) and
 * reports its stdout/stderr back to the SGBs tab.
 *
 * Hard guard: refuses to run unless NODE_ENV === 'development' — Chrome CDP is
 * not available on Vercel, so production deployments get a 403 and use the
 * manual PATCH /api/holdings/sgb-price flow instead.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { NextResponse } from 'next/server';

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

export async function POST(): Promise<NextResponse> {
  if (process.env.NODE_ENV !== 'development') {
    return NextResponse.json(
      {
        error:
          'Local Chrome CDP sync is only available in local dev. Use Manual Update on Vercel.',
      },
      { status: 403 },
    );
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