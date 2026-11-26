import * as esbuild from 'esbuild';

async function main() {
  await Promise.all([
    esbuild.build({
      entryPoints: ['src/extension.ts'],
      bundle: true,
      outfile: 'dist/extension.js',
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      external: ['vscode'],
      sourcemap: true,
      logLevel: 'info',
    }),
    esbuild.build({
      entryPoints: ['src/testExports.ts'],
      bundle: true,
      outfile: 'dist/test-lib.mjs',
      platform: 'node',
      format: 'esm',
      target: 'node20',
      sourcemap: true,
      logLevel: 'info',
    }),
  ]);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
