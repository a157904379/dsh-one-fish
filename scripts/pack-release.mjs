import { mkdirSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const build = spawnSync(process.execPath, ['client/build.mjs'], { cwd: root, stdio: 'inherit' });
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);
// Root dependency locks can be excluded by npm-compatible packers; ship an explicit copy.
mkdirSync(join(root, 'locks'), { recursive: true });
copyFileSync(join(root, 'pnpm-lock.yaml'), join(root, 'locks', 'pnpm-lock.yaml'));
mkdirSync(join(root, 'verification'), { recursive: true });
const result = spawnSync('pnpm', ['pack', '--pack-destination', 'verification'], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
