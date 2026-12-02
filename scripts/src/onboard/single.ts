/**
 * R2: only one setup or Settings window at a time. The gear, `/settings`, `astra settings` and
 * `astra setup` each start setup; without this each one opened another server and window. The
 * first one writes `setup.lock` (its process id) in the data folder; a later one finds that
 * process still running setup, brings its window to the front and stops. A lock whose process is
 * gone (a crash, a reboot) is taken over, so Settings never stays shut out.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

export const LOCK_FILE = 'setup.lock';
/** The setup window's Chromium class (`openWindow` in onboard.ts). Fixed words only. */
export const SETUP_WINDOW_CLASS = 'org.aios.setup';
export const FOCUS_COMMAND = ['hyprctl', ['dispatch', 'focuswindow', `class:${SETUP_WINDOW_CLASS}`]] as const;

export interface LockProbes {
  /** Whether this process id is running setup now (not just any process that reused the id). */
  runningSetup: (pid: number) => boolean;
}

/** A process is setup when it is alive and its command line runs onboard (tsx onboard.ts, or the built onboard.js). */
export const realLockProbes: LockProbes = {
  runningSetup: (pid) => {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') return false;
    }
    try {
      return /onboard/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8'));
    } catch {
      return false;
    }
  },
};

export type SetupLock = { held: true; release: () => Promise<void> } | { held: false; by: number };

async function holder(path: string): Promise<number | null> {
  try {
    const pid = Number.parseInt((await readFile(path, 'utf8')).trim(), 10);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Takes the lock for this process, or says which running setup holds it. */
export async function takeSetupLock(dir: string, pid: number = process.pid, probes: LockProbes = realLockProbes): Promise<SetupLock> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(path, `${pid}\n`, { flag: 'wx', mode: 0o600 });
      return {
        held: true,
        // Only removes the lock while it is still this process's.
        release: async () => {
          if ((await holder(path)) === pid) await unlink(path).catch(() => undefined);
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const by = await holder(path);
    if (by !== null && by !== pid && probes.runningSetup(by)) return { held: false, by };
    // Left behind: take it over.
    await unlink(path).catch(() => undefined);
  }
  throw new Error(`couldn't take ${path}; remove it if no setup window is open`);
}

/** Brings the open setup window to the front (Hyprland). Best effort: false when it can't. */
export async function focusSetupWindow(run: (cmd: string, args: readonly string[]) => Promise<unknown> = (c, a) => promisify(execFile)(c, [...a], { timeout: 5000 })): Promise<boolean> {
  try {
    await run(FOCUS_COMMAND[0], FOCUS_COMMAND[1]);
    return true;
  } catch {
    return false;
  }
}
