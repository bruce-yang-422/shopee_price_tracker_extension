import {readFileSync} from 'node:fs';
import {defineConfig} from 'vite';
import vue from '@vitejs/plugin-vue';
import {crx} from '@crxjs/vite-plugin';

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
export default defineConfig({
  plugins: [vue(), crx({manifest})],
  build: {target: 'chrome120'}
});
