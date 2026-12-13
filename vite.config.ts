import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: ['chrome110', 'edge110', 'firefox115', 'safari16.4'],
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/three/build/three.core.js')) return 'three-core';
          if (id.includes('/three/')) return 'three-webgl';
        },
      },
    },
  },
});
