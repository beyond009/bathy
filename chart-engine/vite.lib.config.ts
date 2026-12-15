import { defineConfig } from 'vite';

// `npm run build`: the engine as one ES module (unminified, with a source map) for bundlers.
// Declarations come from tsconfig.build.json.
export default defineConfig({
  build: {
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: 'index' },
    outDir: 'dist/lib',
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    target: 'es2022',
  },
});
