import Schema from '@deepseek-ai/schemastery';
import * as memory from './memory/index.js';
import * as social from './channels/social/index.js';
import * as tieba from './channels/tieba/index.js';
import * as native from './channels/native/index.js';
import * as bridge from './channels/bridge/index.js';
import { resolvePaths } from './paths.js';
import { createController, registerHttp, VERSION } from './control.js';
import { createTiebaModelRunner } from './channels/tieba/model-runner.js';
export const name = 'one-fish';
export const inject = ['tools'];
export const version = VERSION;
const section = () => Schema.dict(Schema.any()).default({});
export const Config = Schema.object({
  home: Schema.string().description('One fish data root; defaults to <DSH_HOME>/one-fish.'),
  memory: section(), social: section(), native: section(), tieba: section(), bridge: section(),
});

export const apply = (ctx, config = {}) => {
  const paths = resolvePaths(config);
  const disabled = Object.keys({ memory, social, native, tieba, bridge }).filter(key => config[key]?.enabled === false);
  const persistMemory = async patch => {
    const editor = ctx.get('configEditor');
    const entry = ctx.fiber?.entry;
    if (!editor || entry === undefined) throw new Error('The current profile does not provide a writable configuration editor.');
    await editor.edit(entry, current => ({ ...current, memory: { ...current?.memory, ...patch } }));
  };
  if (!disabled.includes('memory')) ctx.plugin(memory, { ...config.memory, home: paths.home, dataDir: paths.memory, socialDir: paths.social, tiebaDir: paths.tieba, sharedDir: paths.shared, persistConfig: persistMemory });
  if (!disabled.includes('social')) ctx.plugin(social, { ...config.social, home: paths.home, dataDir: paths.social });
  if (!disabled.includes('tieba')) {
    const runModelRound = createTiebaModelRunner(ctx, { cwd: paths.tieba });
    ctx.effect(() => () => runModelRound.dispose());
    ctx.plugin(tieba, { ...config.tieba, home: paths.home, dataDir: paths.tieba, runModelRound });
  }
  const persistNative = async (kind, patch) => {
    const editor = ctx.get('configEditor');
    const entry = ctx.fiber?.entry;
    if (!editor || entry === undefined) throw new Error('The current profile does not provide a writable configuration editor.');
    await editor.edit(entry, current => ({ ...current, native: { ...current?.native, [kind]: { ...current?.native?.[kind], ...patch } } }));
  };
  if (!disabled.includes('native')) ctx.plugin(native, { ...config.native, home: paths.home, persistConfig: persistNative });
  if (!disabled.includes('bridge')) ctx.plugin(bridge, { ...config.bridge, home: paths.home });
  const controller = createController(ctx, { disabled });
  ctx.provide('oneFish', controller);
  ctx.effect(() => () => controller.dispose());
  ctx.inject(['connection'], api => registerHttp(api, controller));
  ctx.effect(() => ctx.tools.register({
    name: 'one_fish_control',
    description: 'Control the built-in One fish memory, login, platform configuration and status through the same methods used by its settings page. Platform publication requires the action-specific confirmation.',
    parameters: { type: 'object', properties: {
      target: { type: 'string', enum: ['host', 'memory', 'social', 'native', 'tieba', 'bridge'] },
      action: { type: 'string' }, args: { type: 'object', additionalProperties: true },
    }, required: ['target', 'action'], additionalProperties: false },
    execute: async (input, exec) => {
      const mind = ctx.get('oneFishMind');
      if (!(await mind?.authorizeManagement?.(exec))) return JSON.stringify({ ok: false, code: 'OWNER_SESSION_REQUIRED', error: 'Manage this bundle from the recognized owner session.' });
      return JSON.stringify(await controller.action(input));
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
  }));
  return () => controller.dispose();
};
