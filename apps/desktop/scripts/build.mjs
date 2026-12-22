// Bundles the main process and the preload script into dist-electron/.
// Both come out as CommonJS: a sandboxed preload script cannot be an ES module.
import { build, context } from 'esbuild'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

export const options = {
  absWorkingDir: root,
  entryPoints: { main: 'src/main.ts', preload: 'src/preload.ts' },
  outdir: 'dist-electron',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
  define: { __APP_VERSION__: JSON.stringify(version) },
}

/** Rebuilds on every change and calls `onRebuild` after each successful build. */
export async function watch(onRebuild) {
  const ctx = await context({
    ...options,
    plugins: [
      {
        name: 'notify',
        setup(b) {
          b.onEnd((result) => {
            if (!result.errors.length) onRebuild()
          })
        },
      },
    ],
  })
  await ctx.watch()
  return ctx
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await build(options)
