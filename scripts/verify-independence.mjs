#!/usr/bin/env node
import { readFile, readdir, stat, realpath, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join, dirname, relative, sep, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findPackageJSON, isBuiltin } from 'node:module';
import { createHash } from 'node:crypto';

const ownRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const oldPackage = /^(?:deepseek-harness-[^/]+|dsh-(?:shared-mind|fish-soul|tieba-(?:dive|scroll))|@wenbin_wb\/dsh-bridge|@local\/dsh-shared-mind)(?:\/|$)/;
const productionDirs = ['memory', 'channels', 'client'];
const ignored = new Set(['node_modules', '.git', '.cordis', '.test-tmp']);
const jsExtensions = new Set(['.js', '.mjs', '.cjs']);
const hash = data => createHash('sha256').update(data).digest('hex');
const inside = (base, file) => file === base || file.startsWith(base + sep);
async function exists(file) { try { return (await stat(file)).isFile(); } catch { return false; } }
async function walk(base) {
  const result = [];
  for (const entry of await readdir(base, { withFileTypes: true })) {
    if (ignored.has(entry.name) || entry.name.startsWith('.test-')) continue;
    const file = join(base, entry.name);
    if (entry.isSymbolicLink()) { result.push({ file, symlink: true }); continue; }
    if (entry.isDirectory()) result.push(...await walk(file));
    else if (entry.isFile()) result.push({ file });
  }
  return result;
}
// A small lexer keeps comments and quoted source examples out of import checks.
// It preserves literal locations; no source is evaluated by this scanner.
function tokens(source) {
  const out = []; let i = 0, line = 1;
  while (i < source.length) {
    const c = source[i];
    if (/\s/.test(c)) { if (c === '\n') line++; i++; continue; }
    if (c === '/' && source[i + 1] === '/') { while (i < source.length && source[i] !== '\n') i++; continue; }
    if (c === '/' && source[i + 1] === '*') { i += 2; while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) { if (source[i++] === '\n') line++; } i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const startLine = line, quote = c; let raw = '', dynamic = false; i++;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') { raw += source[i++]; if (i < source.length) raw += source[i++]; continue; }
        if (source[i] === '\n') line++;
        if (quote === '`' && source[i] === '$' && source[i + 1] === '{') dynamic = true;
        raw += source[i++];
      }
      i++;
      const value = raw.replace(/\\([\\'"`])/g, '$1');
      out.push({ type: dynamic ? 'template' : 'string', value, line: startLine }); continue;
    }
    if (/[A-Za-z_$]/.test(c)) { const at = i++; while (i < source.length && /[\w$]/.test(source[i])) i++; out.push({ type: 'word', value: source.slice(at, i), line }); continue; }
    out.push({ type: 'punct', value: c, line }); i++;
  }
  return out;
}
function imports(source) {
  const list = tokens(source), result = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i], next = list[i + 1];
    if (item.type !== 'word') continue;
    if ((item.value === 'from' || item.value === 'import') && next?.type === 'string') result.push(next);
    if ((item.value === 'import' || item.value === 'require') && next?.value === '(' && list[i + 2]?.type === 'string') result.push(list[i + 2]);
    if (item.value === 'require' && next?.value === '.' && list[i + 2]?.value === 'resolve' && list[i + 3]?.value === '(' && list[i + 4]?.type === 'string') result.push(list[i + 4]);
  }
  return { imports: result, strings: list.filter(t => t.type === 'string') };
}
function targetValues(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(targetValues);
  return value && typeof value === 'object' ? Object.values(value).flatMap(targetValues) : [];
}
function globExpression(value) { return new RegExp('^' + value.replace(/^\.\//, '').split('*').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$'); }
function packageName(specifier) { return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]; }
export async function verifyIndependence({ root = ownRoot, requireInstalled = false } = {}) {
  root = await realpath(resolve(root));
  const problems = [], warnings = [], modules = [], dependencies = [], edges = [];
  const issue = (code, file, detail) => problems.push({ code, file: relative(root, file), detail });
  const manifestFile = join(root, 'package.json');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  const all = await walk(root);
  const allPaths = all.map(item => relative(root, item.file).split(sep).join('/'));
  const prod = all.filter(({ file }) => { const rel = relative(root, file); return ['index.js', 'control.js', 'paths.js'].includes(rel) || productionDirs.some(dir => rel.startsWith(dir + sep)); });
  const declared = { ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies };
  for (const [name, version] of Object.entries({ ...declared, ...manifest.devDependencies })) {
    if (oldPackage.test(name)) issue('OLD_PLUGIN_DEPENDENCY', manifestFile, name);
    if (/^(?:file:|link:|workspace:)|(?:\/home\/|\/Users\/|[A-Z]:\\)/.test(version)) issue('NONPORTABLE_DEPENDENCY', manifestFile, `${name}: ${version}`);
  }
  for (const { file, symlink } of prod) {
    if (symlink) { issue('PRODUCTION_SYMLINK', file, 'Production sources must be self-contained regular files.'); continue; }
    const content = await readFile(file);
    modules.push({ path: relative(root, file), bytes: content.length, sha256: hash(content) });
    if (!jsExtensions.has(extname(file))) continue;
    const parsed = imports(content.toString('utf8'));
    for (const token of parsed.strings) {
      if (token.value === '/opt/google/chrome' && relative(root, file).split(sep).join('/') === 'channels/social/browsers.js') {
        warnings.push({ code: 'STANDARD_SYSTEM_EXECUTABLE_PROBE', file: relative(root, file), line: token.line, value: token.value });
      } else if (/^(?:\/(?:home|Users|root|tmp|private|opt)\/|[A-Z]:[\\/](?:Users|home)[\\/]|file:\/\/\/)/.test(token.value)) issue('HOST_ABSOLUTE_PATH', file, { line: token.line, value: token.value.slice(0, 180) });
    }
    for (const token of parsed.imports) {
      const specifier = token.value; edges.push({ from: relative(root, file), specifier, line: token.line });
      if (oldPackage.test(specifier)) { issue('OLD_PLUGIN_IMPORT', file, { line: token.line, specifier }); continue; }
      if (isBuiltin(specifier) || specifier.startsWith('node:')) continue;
      if (specifier.startsWith('.')) {
        const target = resolve(dirname(file), specifier.split(/[?#]/)[0]);
        if (!inside(root, target)) issue('RELATIVE_IMPORT_ESCAPES_PACKAGE', file, specifier);
        else if (!await exists(target)) issue('RELATIVE_IMPORT_MISSING', file, { line: token.line, specifier });
      } else if (specifier.startsWith('/') || /^(?:file:|https?:)/.test(specifier)) issue('ABSOLUTE_OR_REMOTE_IMPORT', file, specifier);
      else if (!specifier.startsWith('#')) {
        const name = packageName(specifier);
        if (name === 'react' && relative(root, file).startsWith('client' + sep) && manifest.dsh?.client?.external?.includes('react')) continue;
        if (!Object.hasOwn(declared, name)) issue('UNDECLARED_RUNTIME_DEPENDENCY', file, { line: token.line, specifier });
        dependencies.push(name);
        try {
          const resolved = findPackageJSON(specifier, pathToFileURL(file));
          if (!resolved) throw Object.assign(new Error('No package manifest'), { code: 'MODULE_NOT_FOUND' });
          const nodeModules = join(root, 'node_modules');
          if (!inside(nodeModules, await realpath(resolved))) issue('DEPENDENCY_RESOLVED_OUTSIDE_PACKAGE', file, { specifier, resolved });
        } catch (error) {
          const detail = { specifier, error: error.code || error.message };
          if (requireInstalled) issue('RUNTIME_DEPENDENCY_NOT_INSTALLED', file, detail);
          else warnings.push({ code: 'DEPENDENCY_NOT_INSTALLED', file: relative(root, file), ...detail });
        }
      }
    }
  }
  if (!manifest.files?.length) issue('MANIFEST_FILES_MISSING', manifestFile, 'Explicit release file allowlist is required.');
  const patterns = (manifest.files || []).map(pattern => pattern.replace(/^\.\//, '').replace(/\/$/, ''));
  const included = file => file === 'package.json' || /^(?:readme|licen[sc]e)(?:\.|$)/i.test(file) || patterns.some(pattern => pattern.includes('*') ? globExpression(pattern).test(file) : file === pattern || file.startsWith(pattern + '/'));
  const required = ['index.js', 'control.js', 'paths.js', 'README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', ...targetValues(manifest.exports), ...targetValues(manifest.dsh?.bundle?.patch)].map(file => file.replace(/^\.\//, ''));
  for (const entry of required) {
    const matches = entry.includes('*') ? allPaths.filter(file => globExpression(entry).test(file)) : allPaths.filter(file => file === entry);
    if (!matches.length) issue('MANIFEST_RESOURCE_MISSING', manifestFile, entry);
    for (const match of matches) if (!included(match)) issue('MANIFEST_RESOURCE_NOT_PACKED', manifestFile, match);
  }
  for (const { path } of modules) if (!included(path.split(sep).join('/'))) issue('PRODUCTION_MODULE_NOT_PACKED', manifestFile, path);
  const licenses = allPaths.filter(file => file.startsWith('licenses/'));
  if (licenses.length < 5) issue('VENDORED_LICENSES_INCOMPLETE', manifestFile, licenses);
  for (const license of ['LICENSE', 'THIRD-PARTY-NOTICES.md', ...licenses]) {
    const text = await readFile(join(root, license), 'utf8').catch(() => '');
    if (text.trim().length < 40) issue('LICENSE_EMPTY_OR_MISSING', join(root, license), license);
    if (!included(license)) issue('LICENSE_NOT_PACKED', manifestFile, license);
  }
  const lock = await exists(join(root, 'pnpm-lock.yaml')) ? 'pnpm-lock.yaml' : await exists(join(root, 'locks/pnpm-lock.yaml')) ? 'locks/pnpm-lock.yaml' : null;
  if (!lock) issue('FROZEN_LOCKFILE_MISSING', manifestFile, 'Release must include locks/pnpm-lock.yaml or pnpm-lock.yaml.');
  if (manifest.dsh?.client?.external?.some(name => name !== 'react')) issue('UNEXPECTED_CLIENT_EXTERNAL', manifestFile, manifest.dsh.client.external);
  return { schemaVersion: 2, ok: problems.length === 0, requireInstalled, root, package: { name: manifest.name, version: manifest.version, engines: manifest.engines }, productionFiles: modules.sort((a,b) => a.path.localeCompare(b.path)), importEdges: edges, runtimeDependencies: [...new Set(dependencies)].sort(), licenses, lock, problems, warnings };
}

async function main() {
  const args = process.argv.slice(2); let root = ownRoot, json, requireInstalled = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root') root = resolve(args[++i]);
    else if (args[i] === '--json') json = resolve(args[++i]);
    else if (args[i] === '--require-installed') requireInstalled = true;
    else if (args[i] === '--help') { console.log('node scripts/verify-independence.mjs [--root DIR] [--require-installed] [--json REPORT.json]'); return; }
    else throw new Error(`Unknown argument: ${args[i]}`);
  }
  const result = await verifyIndependence({ root, requireInstalled });
  if (json) { await mkdir(dirname(json), { recursive: true }); await writeFile(json, JSON.stringify(result, null, 2) + '\n'); }
  console.log(JSON.stringify({ ok: result.ok, package: result.package, files: result.productionFiles.length, dependencies: result.runtimeDependencies, licenseFiles: result.licenses.length, problems: result.problems, warnings: result.warnings }, null, 2));
  if (!result.ok) process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.stack); process.exitCode = 1; });
