import { homedir } from 'node:os';
import { resolve, join } from 'node:path';

/** `home` always denotes this bundle's data root, never a profile or package. */
export function resolvePaths(config = {}, env = process.env) {
  const home = resolve(config.home || join(env.DSH_HOME || join(homedir(), '.dsh'), 'one-fish'));
  return Object.freeze({ home, memory: join(home, 'memory'), social: join(home, 'social'), tieba: join(home, 'tieba'), shared: join(home, 'shared'), native: join(home, 'native'), bridge: join(home, 'bridge') });
}
