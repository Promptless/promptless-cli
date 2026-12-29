import { defineConfig } from 'tsup'

export default defineConfig({
  entry: {
    'legacy-doc-suggestions': 'src/legacy-docs/suggestions.ts',
    'legacy-doc-citations': 'src/legacy-docs/citations.ts',
    'legacy-doc-triggers': 'src/legacy-docs/triggers.ts',
    'legacy-doc-notifications': 'src/legacy-docs/notifications.ts',
    'promptless-comms': 'src/comms/main.ts',
    cli: 'src/cli.ts',
    'promptless-terms': 'src/terms/main.ts',
    'who-is-who': 'src/who-is-who/main.ts',
    'resolve-tool': 'src/terms/resolve-tool.ts',
  },
  format: ['esm'],
  target: 'node22',
  outDir: 'dist',
  outExtension: () => ({ js: '.js' }),
  clean: true,
  // Bundle every dep (remark, unified, …) into a single file so the installed
  // package has zero runtime dependencies — works for both npm and pnpm users.
  noExternal: [/.*/],
  splitting: false,
  sourcemap: false,
  dts: false,
  minify: false,
  shims: false,
  // Bundled CJS deps call `require(...)` internally. In an ESM bundle those
  // become a shim that throws on dynamic require, so we expose a real CJS
  // `require` via createRequire.
  banner: {
    js: "import { createRequire as __promptless_createRequire } from 'module'; const require = __promptless_createRequire(import.meta.url);",
  },
  // The executable shebangs are preserved into dist/ by tsup.
})
