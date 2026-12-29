import { defineConfig } from 'astro/config';

const site = new URL(process.env.SITE_URL || 'http://localhost:4321/');
export default defineConfig({
  output: 'static',
  srcDir: './src/web',
  site: site.origin,
  base: site.pathname,
  build: { format: 'directory', inlineStylesheets: 'always' },
  devToolbar: { enabled: false },
});
