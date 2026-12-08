import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import * as memory from '../memory/index.js';

// Resolve real SDKs only inside this project's installed dependency tree.
const own=createRequire(import.meta.url);
const dependencyRoot=realpathSync(new URL('../node_modules/',import.meta.url))+sep;
const inOwnTree=file=>{assert.ok(realpathSync(file).startsWith(dependencyRoot),`SDK_OUTSIDE_PROJECT: ${file}`);return file;};
const cli=createRequire(inOwnTree(own.resolve('@deepseek-ai/dsh/package.json')));
const {Context}=await import(pathToFileURL(inOwnTree(own.resolve('@deepseek-ai/cordis'))).href);
const {default:SystemPrompt}=await import(pathToFileURL(inOwnTree(cli.resolve('@deepseek-ai/dsh-system-prompt'))).href);
const {ToolsService}=await import(pathToFileURL(inOwnTree(own.resolve('@deepseek-ai/dsh-tools'))).href);

test('memory registers real Host tool/prompt services using the installed DSH SDK with zero network', async t => {
  const dir=mkdtempSync(join(tmpdir(),'one-fish-memory-sdk-'));
  const ctx=new Context(); const previous=globalThis.fetch; let requests=0;
  globalThis.fetch=()=>{requests++;throw new Error('NETWORK_FORBIDDEN_IN_MEMORY_SDK_FIXTURE');};
  let service;
  t.after(async()=>{await service?.dispose();await ctx.fiber.dispose();globalThis.fetch=previous;rmSync(dir,{recursive:true,force:true});});
  const parse=(schema,value)=>typeof schema==='function'?schema(value):schema.parse(value);
  new SystemPrompt(ctx,parse(SystemPrompt.Config,{includeHarnessIdentity:false}));
  new ToolsService(ctx);
  ctx.provide('agents',{list:()=>[]});
  service=memory.apply(ctx,{home:dir});
  assert.equal(ctx.get('oneFishMind'),service); assert.equal(ctx.get('sharedMind'),service);
  const defs=ctx.tools.definitions(); assert.equal(defs.length,10);
  assert.ok(defs.every(def=>def.parameters.type==='object' && typeof def.output.render==='function'));
  const status=defs.find(def=>def.name==='shared_mind_status'); assert.equal(JSON.parse(await status.execute({},{})).version,'2.0.0');
  assert.equal(service.status().learningEnabled,false); assert.equal(requests,0);
  await service.dispose(); assert.equal(ctx.tools.definitions().length,0);
});
