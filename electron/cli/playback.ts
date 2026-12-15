import { initDatabase } from '../db';
import { getSettings, saveSettings } from '../settings';
import { logger } from '../logger';
import { out } from './shared';

export type RepeatMode = 'off' | 'all' | 'one';

export function readPlaybackSettings(settings: ReturnType<typeof getSettings>): {
  shuffleEnabled: boolean;
  repeatMode: RepeatMode;
} {
  const rawRepeat = settings.repeatMode;
  const repeatMode: RepeatMode =
    rawRepeat === 'all' || rawRepeat === 'one' || rawRepeat === 'off' ? rawRepeat : 'off';
  return {
    shuffleEnabled: Boolean(settings.shuffleEnabled),
    repeatMode,
  };
}

/**
 * Inspect or update persisted playback controls (shuffleEnabled and repeatMode) from the CLI.
 * @calledBy electron/cli/index.ts (main)
 * @calls initDatabase, getSettings, saveSettings, readPlaybackSettings, logger.info
 */
export async function cmdPlayback(
  sub: string | undefined,
  restPositional: string[],
  asJson: boolean
): Promise<number> {
  initDatabase();
  const current = readPlaybackSettings(getSettings());
  const action = (sub || 'status').trim().toLowerCase();

  if (action === 'status') {
    const payload = { ok: true, ...current };
    if (asJson) {
      out(payload, true);
    } else {
      console.log(`Shuffle : ${current.shuffleEnabled ? 'on' : 'off'}`);
      console.log(`Repeat  : ${current.repeatMode}`);
    }
    return 0;
  }

  if (action === 'shuffle') {
    const rawArg = (restPositional[0] || '').trim().toLowerCase();
    if (!rawArg) {
      const payload = { ok: true, ...current, changed: false };
      if (asJson) {
        out(payload, true);
      } else {
        console.log(`Shuffle: ${current.shuffleEnabled ? 'on' : 'off'}`);
      }
      return 0;
    }

    let nextShuffle: boolean;
    if (rawArg === 'on' || rawArg === 'true' || rawArg === '1') {
      nextShuffle = true;
    } else if (rawArg === 'off' || rawArg === 'false' || rawArg === '0') {
      nextShuffle = false;
    } else if (rawArg === 'toggle') {
      nextShuffle = !current.shuffleEnabled;
    } else {
      throw new Error('Usage: cli playback shuffle [on|off|toggle] [--json]');
    }

    const changed = nextShuffle !== current.shuffleEnabled;
    const saved = saveSettings({ shuffleEnabled: nextShuffle });
    const updated = readPlaybackSettings(saved);
    logger.info(
      'PLAYBACK',
      `CLI updated shuffleEnabled (${current.shuffleEnabled} -> ${updated.shuffleEnabled})`,
      { previous: current.shuffleEnabled, shuffleEnabled: updated.shuffleEnabled, changed },
      undefined,
      'cli'
    );
    const payload = { ok: true, ...updated, changed };
    if (asJson) {
      out(payload, true);
    } else {
      console.log(`Shuffle: ${updated.shuffleEnabled ? 'on' : 'off'}${changed ? ' (updated)' : ' (unchanged)'}`);
    }
    return 0;
  }

  if (action === 'repeat') {
    const rawArg = (restPositional[0] || '').trim().toLowerCase();
    if (!rawArg) {
      const payload = { ok: true, ...current, changed: false };
      if (asJson) {
        out(payload, true);
      } else {
        console.log(`Repeat: ${current.repeatMode}`);
      }
      return 0;
    }

    let nextRepeat: RepeatMode;
    if (rawArg === 'off' || rawArg === 'all' || rawArg === 'one') {
      nextRepeat = rawArg;
    } else if (rawArg === 'cycle' || rawArg === 'toggle') {
      nextRepeat = current.repeatMode === 'off' ? 'all' : current.repeatMode === 'all' ? 'one' : 'off';
    } else {
      throw new Error('Usage: cli playback repeat [off|all|one|cycle] [--json]');
    }

    const changed = nextRepeat !== current.repeatMode;
    const saved = saveSettings({ repeatMode: nextRepeat });
    const updated = readPlaybackSettings(saved);
    logger.info(
      'PLAYBACK',
      `CLI updated repeatMode (${current.repeatMode} -> ${updated.repeatMode})`,
      { previous: current.repeatMode, repeatMode: updated.repeatMode, changed },
      undefined,
      'cli'
    );
    const payload = { ok: true, ...updated, changed };
    if (asJson) {
      out(payload, true);
    } else {
      console.log(`Repeat: ${updated.repeatMode}${changed ? ' (updated)' : ' (unchanged)'}`);
    }
    return 0;
  }

  throw new Error('Usage: cli playback <status | shuffle [on|off|toggle] | repeat [off|all|one|cycle]> [--json]');
}
