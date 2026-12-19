import { defineConfig } from 'tsup';

// Bundles the stdio and HTTP entry points with all dependencies for the Docker image.
export default defineConfig({
  entry: { stdio: 'src/stdio.ts', http: 'src/http.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  clean: true,
  splitting: false,
  noExternal: [/.*/],
  external: ['pg-native'],
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});
