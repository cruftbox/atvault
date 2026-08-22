import esbuild from 'esbuild'

const prod = process.argv[2] === 'production'

// Obsidian mobile has no Node/Electron runtime, so nothing here may resolve to a
// node builtin. `platform: browser` makes an accidental `node:crypto` import a
// build error rather than a crash on someone's phone.
const ctx = await esbuild.context({
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: ['obsidian', 'electron'],
  format: 'cjs',
  target: 'es2022',
  platform: 'browser',
  logLevel: 'info',
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  outfile: 'main.js',
})

if (prod) {
  await ctx.rebuild()
  process.exit(0)
} else {
  await ctx.watch()
}
