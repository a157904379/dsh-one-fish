#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, appendFile, readdir, rm, realpath, stat, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, relative, sep, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = data => createHash('sha256').update(data).digest('hex');
const inside = (base, path) => path === base || path.startsWith(base + sep);
async function fileExists(file) { try { return (await stat(file)).isFile(); } catch { return false; } }
async function fileList(root) {
  const list = [];
  async function visit(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const file = join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`UNEXPECTED_SYMLINK: ${relative(root, file)}`);
      if (entry.isDirectory()) await visit(file);
      else { const content = await readFile(file); list.push({ path: relative(root, file), bytes: content.length, sha256: sha256(content) }); }
    }
  }
  await visit(root); return list.sort((a,b) => a.path.localeCompare(b.path));
}
export function createCleanEnvironment(temporaryRoot, inherited = process.env) {
  const environment = {};
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'SYSTEMROOT', 'WINDIR']) if (inherited[key]) environment[key] = inherited[key];
  const home = join(temporaryRoot, 'home');
  Object.assign(environment, {
    HOME: home, USERPROFILE: home, APPDATA: join(home, 'appdata'), LOCALAPPDATA: join(home, 'localappdata'),
    DSH_HOME: join(temporaryRoot, 'dsh-home'), DSH_TELEMETRY_DISABLED: '1',
    TMPDIR: join(temporaryRoot, 'tmp'), TMP: join(temporaryRoot, 'tmp'), TEMP: join(temporaryRoot, 'tmp'),
    XDG_CONFIG_HOME: join(temporaryRoot, 'config'), XDG_DATA_HOME: join(temporaryRoot, 'data'),
    XDG_CACHE_HOME: join(temporaryRoot, 'cache'), XDG_STATE_HOME: join(temporaryRoot, 'state'),
    NPM_CONFIG_USERCONFIG: join(temporaryRoot, 'empty.npmrc'), NPM_CONFIG_GLOBALCONFIG: join(temporaryRoot, 'empty-global.npmrc'),
    NPM_CONFIG_CACHE: join(temporaryRoot, 'npm-cache'), PNPM_HOME: join(temporaryRoot, 'pnpm-home'),
    CI: 'true', ONE_FISH_TEST_TEMP: join(temporaryRoot, 'tmp'),
  });
  return environment;
}
export function summarizeAudits(audits, expectedProcesses, invalidFiles = []) {
  const loaded = audits.filter(audit => audit.preloadLoaded === true);
  const missingPids = [], missingTestFiles = [];
  const expected = expectedProcesses.map(value => typeof value === 'number' ? { pid: value } : value);
  for (const stage of expected) {
    if (stage.testFiles?.length) {
      for (const file of stage.testFiles) if (!loaded.some(audit => audit.parentPid === stage.pid && audit.entry === file)) missingTestFiles.push({ pid: stage.pid, file });
      if (missingTestFiles.some(item => item.pid === stage.pid)) missingPids.push(stage.pid);
    } else if (!loaded.some(audit => audit.pid === stage.pid)) missingPids.push(stage.pid);
  }
  return {
    processes: audits.length, expectedProcesses: expected.length, missingPids: [...new Set(missingPids)], missingTestFiles, invalidFiles,
    complete: expected.length > 0 && missingPids.length === 0 && invalidFiles.length === 0 && audits.every(audit => audit.preloadLoaded === true),
    networkAttempts: audits.flatMap(audit => audit.networkAttempts || []),
    oldPluginAttempts: audits.flatMap(audit => audit.oldPluginAttempts || []),
    outsidePackageImports: audits.flatMap(audit => audit.outsidePackageImports || []),
    outsideFileImports: audits.flatMap(audit => audit.outsideFileImports || []),
  };
}
export const fenceSource = `import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dgram from 'node:dgram';
import dns from 'node:dns';
import {writeFileSync,realpathSync} from 'node:fs';
import {join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {syncBuiltinESMExports,registerHooks} from 'node:module';
const root=realpathSync(process.env.ONE_FISH_CLEAN_ROOT),sandbox=realpathSync(process.env.ONE_FISH_CLEAN_SANDBOX),auditDir=process.env.ONE_FISH_AUDIT_DIR;
const inside=(base,path)=>path===base||path.startsWith(base+sep);
const audit={pid:process.pid,parentPid:process.ppid,entry:process.argv[1]||null,preloadLoaded:true,networkAttempts:[],oldPluginAttempts:[],outsidePackageImports:[],outsideFileImports:[]};
const persist=()=>writeFileSync(join(auditDir,'process-'+process.pid+'.json'),JSON.stringify(audit,null,2)+'\\n');
const denied=kind=>(...args)=>{audit.networkAttempts.push({kind});persist();throw new Error('CLEAN_PLATFORM_NETWORK_FORBIDDEN:'+kind);};
globalThis.fetch=denied('fetch');
net.connect=net.createConnection=denied('net');net.Socket.prototype.connect=denied('socket');tls.connect=denied('tls');
http.request=http.get=denied('http');https.request=https.get=denied('https');dgram.createSocket=denied('udp');
for(const object of [dns,dns.promises,dns.Resolver?.prototype,dns.promises?.Resolver?.prototype]){
 for(const key of Object.getOwnPropertyNames(object||{}))if(/^(?:lookup|resolve|reverse)/.test(key)&&typeof object[key]==='function')object[key]=denied('dns:'+key);
}
syncBuiltinESMExports();
registerHooks({resolve(specifier,context,next){
 if(/^(?:deepseek-harness-[^/]+|dsh-(?:shared-mind|fish-soul|tieba-(?:dive|scroll))|@wenbin_wb\\/dsh-bridge|@local\\/dsh-shared-mind)(?:\\/|$)/.test(specifier)){audit.oldPluginAttempts.push(specifier);persist();throw new Error('CLEAN_OLD_PLUGIN_FORBIDDEN');}
 const result=next(specifier,context);
 if(result.url.startsWith('file:')){const path=realpathSync(fileURLToPath(result.url));
  if(path.includes(sep+'node_modules'+sep)&&!inside(root,path)){audit.outsidePackageImports.push(path);persist();throw new Error('CLEAN_DEPENDENCY_OUTSIDE_PACKAGE');}
  if(!inside(sandbox,path)){audit.outsideFileImports.push(path);persist();throw new Error('CLEAN_FILE_IMPORT_OUTSIDE_SANDBOX');}
 }
 return result;
}});
persist();process.on('exit',persist);
`;

export async function verifyClean(options) {
  const archive = await realpath(resolve(options.archive));
  const reportFile = resolve(options.report || join(workspace, 'verification', 'clean-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'));
  if (!inside(join(workspace, 'verification'), reportFile) || !basename(reportFile).startsWith('clean-')) throw new Error('Report must be verification/clean-*.json');
  const prefix = reportFile.replace(/\.json$/, '');
  const logFile = prefix + '.log';
  await mkdir(dirname(reportFile), { recursive: true });
  await writeFile(logFile, '');
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'one-fish-clean-'));
  const report = { schemaVersion: 2, startedAt: new Date().toISOString(), ok: false, archive: { path: archive, sha256: sha256(await readFile(archive)) }, node: process.version, pnpm: null, temporaryRoot, stages: [], isolation: { previousProfileUsed: false, oldRuntimePackageUsed: false, environmentInherited: false, removedVariables: ['DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_INSTALL_DIR', 'DSH_NODE_EXECUTABLE', 'NODE_PATH', 'NODE_OPTIONS'], registryNetwork: 'allowed only for frozen dependency installation with lifecycle scripts disabled', modelNetworkRequests: null, platformNetworkRequests: null, audit: null }, tiers: { sdkHost: 'pending', realDshConfigLoader: 'pending', visual: 'pending: no browser control in this session' }, cleanup: { attempted: false, removed: false }, problems: [] };
  const environment = createCleanEnvironment(temporaryRoot);
  report.isolation.environmentKeys = Object.keys(environment).sort();
  report.isolation.home = environment.HOME;
  // Proxy routing is permitted only for dependency installation, never for runtime checks.
  const installEnvironment = { ...environment };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']) if (process.env[key]) installEnvironment[key] = process.env[key];
  const expectedAuditPids = [];
  for (const path of ['home', 'home/appdata', 'home/localappdata', 'dsh-home', 'tmp', 'config', 'data', 'cache', 'state', 'npm-cache', 'pnpm-home', 'unpack', 'audit']) await mkdir(join(temporaryRoot, path), { recursive: true });
  await writeFile(environment.NPM_CONFIG_USERCONFIG, '');
  await writeFile(environment.NPM_CONFIG_GLOBALCONFIG, '');
  const run = async (name, command, args, { cwd = temporaryRoot, env = environment, timeoutMs = 120000, required = true } = {}) => {
    const stage = { name, command, args, cwd, startedAt: new Date().toISOString(), exitCode: null, signal: null, timedOut: false };
    report.stages.push(stage);
    await appendFile(logFile, '\n=== ' + name + ' ===\n' + JSON.stringify({ command, args }) + '\n');
    console.log('[clean] ' + name);
    let output = '';
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    stage.pid = child.pid;
    if (env.ONE_FISH_AUDIT_DIR === join(temporaryRoot, 'audit') && child.pid) expectedAuditPids.push({ pid: child.pid, ...(args.includes('--test') ? { testFiles: args.filter(arg => arg.endsWith('.test.mjs')).map(file => resolve(cwd, file)) } : {}) });
    const writes = [];
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk.toString(); writes.push(appendFile(logFile, chunk)); });
    const timer = setTimeout(() => { stage.timedOut = true; try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch {} }, timeoutMs);
    try {
      await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', (code, signal) => { stage.exitCode = code; stage.signal = signal; resolve(); }); });
      await Promise.all(writes);
    } finally { clearTimeout(timer); stage.finishedAt = new Date().toISOString(); }
    stage.outputSha256 = sha256(output);
    await appendFile(logFile, '\n[exit code: ' + stage.exitCode + ', signal: ' + stage.signal + ']\n');
    if (required && stage.exitCode !== 0) throw new Error(`STAGE_FAILED: ${name} exit=${stage.exitCode} signal=${stage.signal}`);
    return { stage, output };
  };
  try {
    const pnpm = await run('pnpm-version', 'pnpm', ['--version']); report.pnpm = pnpm.output.trim();
    const list = await run('archive-file-list', 'tar', ['-tzf', archive]);
    const archivePaths = list.output.trim().split(/\r?\n/).filter(Boolean);
    if (!archivePaths.length || archivePaths.some(path => path.startsWith('/') || path.split('/').includes('..') || path.includes('\\') || path.includes('/node_modules/') || /(?:^|\/)\.env(?:$|\.)|(?:^|\/)\.credentials(?:\.|$)/.test(path))) throw new Error('ARCHIVE_PATH_OR_SECRET_FILE_FORBIDDEN');
    const types = await run('archive-file-types', 'tar', ['-tvzf', archive]);
    if (types.output.split('\n').filter(Boolean).some(line => !/^[d-]/.test(line))) throw new Error('ARCHIVE_NONREGULAR_ENTRY_FORBIDDEN');
    report.archive.entries = archivePaths;
    await run('extract-release', 'tar', ['--no-same-owner', '--no-same-permissions', '-xzf', archive, '-C', join(temporaryRoot, 'unpack')]);
    const packageRoot = await fileExists(join(temporaryRoot, 'unpack/package/package.json')) ? join(temporaryRoot, 'unpack/package') : join(temporaryRoot, 'unpack');
    report.packageRoot = packageRoot;
    report.releaseFiles = await fileList(packageRoot);
    await writeFile(prefix + '-files.json', JSON.stringify(report.releaseFiles, null, 2) + '\n');
    if (!await fileExists(join(packageRoot, 'pnpm-lock.yaml'))) {
      if (!await fileExists(join(packageRoot, 'locks/pnpm-lock.yaml'))) throw new Error('ARCHIVE_FROZEN_LOCKFILE_MISSING');
      await copyFile(join(packageRoot, 'locks/pnpm-lock.yaml'), join(packageRoot, 'pnpm-lock.yaml'));
      report.lockSource = 'locks/pnpm-lock.yaml';
    } else report.lockSource = 'pnpm-lock.yaml';
    const lockBefore = await readFile(join(packageRoot, 'pnpm-lock.yaml'));
    report.lockSha256 = sha256(lockBefore);
    const installArgs = ['install', '--frozen-lockfile', '--ignore-scripts', '--prefer-offline', '--config.manage-package-manager-versions=false'];
    if (options.storeDir) installArgs.push('--store-dir', resolve(options.storeDir));
    await run('frozen-independent-install', 'pnpm', installArgs, { cwd: packageRoot, env: installEnvironment, timeoutMs: 600000 });
    if (sha256(await readFile(join(packageRoot, 'pnpm-lock.yaml'))) !== report.lockSha256) throw new Error('FROZEN_LOCK_CHANGED');
    const requireCheck = `import {createRequire} from 'node:module';import {realpathSync} from 'node:fs';import {join,sep} from 'node:path';const req=createRequire(new URL('./package.json',import.meta.url));const files=['@deepseek-ai/dsh/package.json','@deepseek-ai/cordis','@deepseek-ai/dsh-tools'].map(x=>realpathSync(req.resolve(x)));for(const file of files)if(!file.startsWith(realpathSync(join(process.cwd(),'node_modules'))+sep))throw new Error('DEPENDENCY_OUTSIDE_CLEAN_TREE');console.log(JSON.stringify({resolved:files}));`;
    const importCheck = `const m=await import('./index.js');if(typeof m.apply!=='function')throw new Error('ENTRY_APPLY_MISSING');console.log(JSON.stringify({entry:'imported',name:m.name,version:m.version,networkFenceActive:true}));`;
    const fence = join(temporaryRoot, 'network-fence.mjs'); await writeFile(fence, fenceSource);
    const testEnv = { ...environment, ONE_FISH_CLEAN_ROOT: packageRoot, ONE_FISH_CLEAN_SANDBOX: temporaryRoot, ONE_FISH_AUDIT_DIR: join(temporaryRoot, 'audit'), NODE_OPTIONS: '--import=' + pathToFileURL(fence).href };
    const fenceAuditDir = join(temporaryRoot, 'fence-audit'); await mkdir(fenceAuditDir);
    const fenceCheck = `import assert from 'node:assert/strict';import net from 'node:net';import tls from 'node:tls';import http from 'node:http';import https from 'node:https';import dns from 'node:dns';import dgram from 'node:dgram';import {pathToFileURL} from 'node:url';for(const call of [()=>fetch('https://fixture.invalid'),()=>net.connect(1,'fixture.invalid'),()=>tls.connect(1,'fixture.invalid'),()=>http.get('http://fixture.invalid'),()=>https.get('https://fixture.invalid'),()=>dgram.createSocket('udp4'),()=>dns.resolveTxt('fixture.invalid'),()=>dns.reverse('192.0.2.1'),()=>new dns.Resolver().resolveSrv('fixture.invalid'),()=>new dns.promises.Resolver().resolveMx('fixture.invalid')])assert.throws(call,/CLEAN_PLATFORM_NETWORK_FORBIDDEN/);await assert.rejects(import('dsh-shared-mind'),/CLEAN_OLD_PLUGIN_FORBIDDEN/);await assert.rejects(import(pathToFileURL(process.execPath).href),/CLEAN_FILE_IMPORT_OUTSIDE_SANDBOX/);console.log(JSON.stringify({fenceSelfTest:true,networkBlocks:10,oldPluginBlocks:1,outsideFileBlocks:1}));`;
    const fenceResult = await run('network-fence-active-self-test', process.execPath, ['--input-type=module', '-e', fenceCheck], { cwd: packageRoot, env: { ...testEnv, ONE_FISH_AUDIT_DIR: fenceAuditDir } });
    const fenceAudit = JSON.parse(await readFile(join(fenceAuditDir, 'process-' + fenceResult.stage.pid + '.json'), 'utf8'));
    report.fenceSelfTest = { passed: fenceAudit.preloadLoaded === true && fenceAudit.networkAttempts?.length === 10 && fenceAudit.oldPluginAttempts?.length === 1 && fenceAudit.outsideFileImports?.length === 1, audit: fenceAudit };
    if (!report.fenceSelfTest.passed) throw new Error('NETWORK_FENCE_SELF_TEST_EVIDENCE_MISSING');
    await run('dependency-resolution-in-own-node-modules', process.execPath, ['--input-type=module', '-e', requireCheck], { cwd: packageRoot, env: testEnv });
    await run('production-closure-manifest-licenses', process.execPath, ['scripts/verify-independence.mjs', '--require-installed', '--json', join(temporaryRoot, 'independence.json')], { cwd: packageRoot, env: testEnv });
    report.independence = JSON.parse(await readFile(join(temporaryRoot, 'independence.json'), 'utf8'));
    await writeFile(prefix + '-independence.json', JSON.stringify(report.independence, null, 2) + '\n');
    if (report.independence.warnings.some(item => item.code === 'DEPENDENCY_NOT_INSTALLED')) throw new Error('CLEAN_RUNTIME_DEPENDENCY_MISSING');
    await run('real-entry-import', process.execPath, ['--input-type=module', '-e', importCheck], { cwd: packageRoot, env: testEnv });
    const tests = (await readdir(join(packageRoot, 'tests'))).filter(name => name.endsWith('.test.mjs')).sort().map(name => 'tests/' + name);
    report.testFiles = tests;
    const suite = await run('full-test-suite', process.execPath, ['--test', '--test-reporter=spec', '--test-timeout=30000', ...tests], { cwd: packageRoot, env: testEnv, timeoutMs: 240000 });
    report.suiteSummary = suite.output.split('\n').filter(line => /tests |pass |fail |cancelled |skipped |duration_ms/.test(line)).slice(-12);
    const hosts = await run('sdk-host-and-real-dsh-loader-load-unload', process.execPath, ['--test', '--test-reporter=spec', '--test-timeout=30000', 'tests/root-host.test.mjs'], { cwd: packageRoot, env: testEnv, timeoutMs: 60000 });
    report.tiers.sdkHost = hosts.output.includes('"tier":"sdk-host"') ? 'passed' : 'missing-evidence';
    report.tiers.realDshConfigLoader = hosts.output.includes('"tier":"real-dsh-config-loader"') ? 'passed' : 'missing-evidence';
    if (Object.values(report.tiers).some(value => value === 'missing-evidence')) throw new Error('HOST_TIER_EVIDENCE_MISSING');
    report.ok = true;
  } catch (error) { report.problems.push({ message: error.message, stack: error.stack }); }
  finally {
    const audits = [], invalidFiles = [];
    for (const file of await readdir(join(temporaryRoot, 'audit')).catch(() => [])) {
      try {
        const audit = JSON.parse(await readFile(join(temporaryRoot, 'audit', file), 'utf8'));
        if (!/^process-\d+\.json$/.test(file) || !Number.isSafeInteger(audit.pid) || ['networkAttempts', 'oldPluginAttempts', 'outsidePackageImports', 'outsideFileImports'].some(key => !Array.isArray(audit[key]))) throw new Error('INVALID_AUDIT_SHAPE');
        audits.push(audit);
      } catch (error) { invalidFiles.push({ file, message: error.message }); }
    }
    report.isolation.audit = summarizeAudits(audits, expectedAuditPids, invalidFiles);
    const summary = report.isolation.audit;
    if (summary.complete) {
      report.isolation.platformNetworkRequests = summary.networkAttempts.length;
      report.isolation.modelNetworkRequests = summary.networkAttempts.length;
    }
    if (!summary.complete) { report.ok = false; report.problems.push({ message: 'ISOLATION_AUDIT_INCOMPLETE', missingPids: summary.missingPids, missingTestFiles: summary.missingTestFiles, invalidFiles }); }
    if (summary.networkAttempts.length || summary.oldPluginAttempts.length || summary.outsidePackageImports.length || summary.outsideFileImports.length) { report.ok = false; report.problems.push({ message: 'ISOLATION_AUDIT_FAILED', audit: summary }); }
    report.cleanup.attempted = true;
    try { await rm(temporaryRoot, { recursive: true, force: true }); report.cleanup.removed = !await stat(temporaryRoot).then(() => true, () => false); }
    catch (error) { report.ok = false; report.cleanup.error = error.message; }
    report.finishedAt = new Date().toISOString();
    report.evidence = { report: relative(workspace, reportFile), log: relative(workspace, logFile), fileList: relative(workspace, prefix + '-files.json'), processAudit: relative(workspace, prefix + '-audit.json') };
    await writeFile(prefix + '-audit.json', JSON.stringify({ summary, processes: audits }, null, 2) + '\n');
    await writeFile(reportFile, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ ok: report.ok, report: reportFile, archiveSha256: report.archive.sha256, tiers: report.tiers, isolation: report.isolation.audit, cleanup: report.cleanup, problems: report.problems.map(problem => problem.message) }, null, 2));
  }
  return report;
}
async function main() {
  const args = process.argv.slice(2), options = {};
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--archive') options.archive = args[++index];
    else if (args[index] === '--report') options.report = args[++index];
    else if (args[index] === '--store-dir') options.storeDir = args[++index];
    else if (args[index] === '--help') { console.log('node scripts/verify-clean.mjs --archive FINAL.tgz [--report verification/clean-NAME.json] [--store-dir PNPM_STORE]'); return; }
    else throw new Error(`Unknown argument: ${args[index]}`);
  }
  if (!options.archive) throw new Error('--archive FINAL.tgz is required; a checkout is never a clean acceptance input.');
  const report = await verifyClean(options); if (!report.ok) process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.stack); process.exitCode = 1; });
