import { AsyncLocalStorage } from 'node:async_hooks'
import path from 'node:path'
import os from 'node:os'

const scopes = new AsyncLocalStorage()
/** A library call must belong to an instance; no mutable process.env routing. */
export function createRuntime(config = {}) {
  const home = path.resolve(config.home || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'one-fish'))
  return {
    home,
    dataDir: path.resolve(config.dataDir || path.join(home, 'tieba')),
    sharedDir: path.resolve(config.sharedDir || path.join(home, 'shared')),
    options: config,
    network: { lastAt: 0, GAP_MS: 1200, BREAKER_MIN: 30, CURL_BIN: config.curlBin || 'curl', FID: new Map(), TBS: { value: '', at: 0 }, BREAKER_ENABLED: true },
    runner: { current: null, stopped: false, completed: null },
    disposed: false,
  }
}
export function runtime() {
  const value = scopes.getStore()
  if (!value) throw new Error('Tieba instance scope is required')
  return value
}
export const dataDir = () => runtime().dataDir
export const sharedDir = () => runtime().sharedDir
export const withRuntime = (instance, fn) => scopes.run(instance, fn)
export const bindRuntime = (instance, fn) => (...args) => withRuntime(instance, () => fn(...args))
export const net = () => runtime().network

export function sharedMind() {
  try { return runtime().options.getSharedMind?.() || null } catch { return null }
}
export function socialContext(query = '') {
  const mind = sharedMind()
  try { return String(mind?.socialContext?.(String(query), 'tieba') || mind?.personaText?.() || '') } catch { return '' }
}
