/** Native SDK diagnostic arguments can contain URLs, message ids or credentials.
 * Only static severity events leave the built-in transport logger. */
export function nativePrivacyLogger(ctx, channel) {
  const log = ctx.logger?.('one-fish-native');
  return Object.fromEntries(['debug','info','warn','error'].map(level => [level, () => {
    log?.[level]?.(`native:${channel}:${level}`);
  }]));
}
