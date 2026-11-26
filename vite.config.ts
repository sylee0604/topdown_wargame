import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `npm run build` emits dist/index.html with all JS/CSS inlined, so the game
// also runs by double-clicking the file (no server needed).
export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  server: { host: '127.0.0.1', port: 5188, strictPort: true },
  preview: { host: '127.0.0.1', port: 4188, strictPort: true },
  build: { chunkSizeWarningLimit: 1200 },
});
