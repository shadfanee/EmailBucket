import { defineConfig } from 'tsup';

// Bundles the server and all dependencies into one file for the Docker image.
export default defineConfig({
  entry: { server: 'src/main.ts', 'reset-login': 'src/reset-login.ts' },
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
