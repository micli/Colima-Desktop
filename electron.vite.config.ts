// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { readFileSync } from 'node:fs';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
  version: string;
  dependencies: Record<string, string>;
};
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as {
  packages: Record<string, { version?: string; license?: string }>;
};
const copyright = readFileSync('LICENSE', 'utf8').match(/^Copyright .+$/m)?.[0];
if (!copyright || !manifest.version || !manifest.dependencies) {
  throw new Error('Unable to read About metadata');
}
const libraries = [...new Set([...Object.keys(manifest.dependencies), 'electron', 'tailwindcss'])].map((name) => {
  const entry = lock.packages[`node_modules/${name}`];
  if (!entry?.version || !entry.license) throw new Error(`Missing About metadata for ${name}`);
  return { name, version: entry.version, license: entry.license };
});

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    define: {
      __ABOUT_INFO__: JSON.stringify({ version: manifest.version, copyright, libraries })
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'development-content-security-policy',
        transformIndexHtml(html, context) {
          if (!context.server) return html;
          return html
            .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
            .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
            .replace("connect-src 'none'", "connect-src 'self' ws://localhost:* ws://127.0.0.1:*");
        }
      }
    ]
  }
});
