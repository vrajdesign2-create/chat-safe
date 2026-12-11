// Bundles the extension into dist/. Usage: node build.mjs [--watch]
import { context } from 'esbuild';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { makePng } from './scripts/make-icons.mjs';

const watch = process.argv.includes('--watch');

await rm('dist', { recursive: true, force: true });
await mkdir('dist/icons', { recursive: true });

await cp('src/manifest.json', 'dist/manifest.json');
await cp('src/options/options.html', 'dist/options.html');
await cp('src/options/options.css', 'dist/options.css');
for (const size of [16, 48, 128]) {
  await writeFile(`dist/icons/icon-${size}.png`, makePng(size));
}

const ctx = await context({
  entryPoints: {
    content: 'src/content/index.ts',
    background: 'src/background/service-worker.ts',
    options: 'src/options/options.ts',
  },
  outdir: 'dist',
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  sourcemap: true,
  logLevel: 'info',
});

if (watch) {
  await ctx.watch();
  console.log('Watching for changes. Static files (manifest, options.html/css) are copied once; rerun to refresh them.');
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
