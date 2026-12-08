import { homedir } from 'node:os';
import { resolve, join } from 'node:path';

/** `home` is the independent One Fish root, never a legacy plugin/profile root. */
export function resolveMemoryPaths(config = {}, env = process.env) {
  const home = resolve(config.home || join(env.DSH_HOME || join(homedir(), '.dsh'), 'one-fish'));
  return Object.freeze({
    home,
    dataDir: resolve(config.dataDir || join(home, 'memory')),
    socialDir: resolve(config.socialDir || config.fishDir || join(home, 'social')),
    tiebaDir: resolve(config.tiebaDir || join(home, 'tieba')),
    sharedDir: resolve(config.sharedDir || join(home, 'shared')),
    // Prime is an optional explicit import, not ambient access to a profile store.
    primeDir: config.primeDir ? resolve(config.primeDir) : null,
  });
}
