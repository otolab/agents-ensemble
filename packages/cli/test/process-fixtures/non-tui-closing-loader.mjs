import { registerHooks } from 'node:module';

const indexUrl = new URL('../../dist/index.js', import.meta.url).href;
const shimUrl = new URL('./non-tui-closing-shim.mjs', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === indexUrl && (specifier === './issue-command.js' || specifier === './run-command.js')) {
      return { url: shimUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
await import(indexUrl);
