import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyIndependence } from '../scripts/verify-independence.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(process.env.ONE_FISH_TEST_TEMP || tmpdir(), 'one-fish-root-closure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['memory', 'channels', 'client', 'licenses', 'locale']) await mkdir(join(root, dir));
  const license = 'Synthetic redistributable fixture. Copyright fixture authors. Permission granted for this test.';
  const files = {
    'index.js': "import './memory/index.js';\nexport const name='fixture';\n",
    'control.js': 'export const fixture=true;\n', 'paths.js': 'export const fixture=true;\n',
    'memory/index.js': 'export const fixture=true;\n', 'client/index.js': 'export const fixture=true;\n',
    'locale/en.json': '{"meta":{"title":"Fixture","description":"Fixture"}}',
    'cordis.patch.yml': '- insert: []\n', 'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'README.md': '# Synthetic independent fixture\n', 'LICENSE': license,
    'THIRD-PARTY-NOTICES.md': license, 'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
  };
  for (let i = 0; i < 5; i++) files['licenses/' + i + '.txt'] = license;
  for (const [file, text] of Object.entries(files)) await writeFile(join(root, file), text);
  const manifest = { name: '@fixture/one-fish', version: '1.0.0', type: 'module', license: 'MIT', exports: { '.': './index.js', './client': './client/index.js', './locale/*.json': './locale/*.json', './icon': './icon.svg' }, files: ['index.js', 'control.js', 'paths.js', 'memory', 'channels', 'client', 'locale', 'icon.svg', 'cordis.patch.yml', 'README.md', 'LICENSE', 'licenses', 'THIRD-PARTY-NOTICES.md'], dsh: { bundle: { patch: './cordis.patch.yml' }, client: { external: ['react'] } } };
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
  return { root, manifest };
}
test('root independence scanner accepts complete fixture and ignores import-like comment prose', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'memory/index.js'), "// import missing from 'dsh-fish-soul';\nexport const prose=\"import('./absent.js')\";\n");
  const result = await verifyIndependence(f);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
});
test('root independence scanner rejects old plugins, missing relative modules and host paths', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'memory/index.js'), "import x from 'deepseek-harness-weixin';\nawait import('dsh-fish-soul');\nexport * from './missing.js';\nconst home='/home/fixture/old-profile';\n");
  f.manifest.dependencies = { '@wenbin_wb/dsh-bridge': '2.17.11' };
  await writeFile(join(f.root, 'package.json'), JSON.stringify(f.manifest));
  const result = await verifyIndependence(f), codes = result.problems.map(item => item.code);
  assert.equal(result.ok, false);
  for (const code of ['OLD_PLUGIN_IMPORT', 'OLD_PLUGIN_DEPENDENCY', 'RELATIVE_IMPORT_MISSING', 'HOST_ABSOLUTE_PATH']) assert.ok(codes.includes(code), JSON.stringify(result.problems));
});
test('root independence scanner rejects missing manifest resources and production files omitted from pack', async t => {
  const f = await fixture(t);
  f.manifest.files = f.manifest.files.filter(item => item !== 'memory');
  f.manifest.exports['./missing'] = './missing.js';
  await writeFile(join(f.root, 'package.json'), JSON.stringify(f.manifest));
  const result = await verifyIndependence(f), codes = result.problems.map(item => item.code);
  assert.ok(codes.includes('PRODUCTION_MODULE_NOT_PACKED'));
  assert.ok(codes.includes('MANIFEST_RESOURCE_MISSING'));
});
