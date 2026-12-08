import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

import vue from '@vitejs/plugin-vue';
import type { UserConfig } from 'vite';
import { loadEnv } from 'vite';
import vuetify from 'vite-plugin-vuetify';
import { defineConfig } from 'vitest/config';

import packageJson from './package.json';
import { cssConfig } from './vite.css';

const testExcludes = ['**/node_modules/**', '**/bin/**'];
// Component specs mount Vue, and the web-girder plugin layer reads `window` at
// import time, so anything reaching it needs a DOM.
const domTests = [
  'src/components/**/*.spec.ts',
  'dive-common/components/**/*.spec.ts',
  'dive-common/store/**/*.spec.ts',
  'platform/web-girder/**/*.spec.ts',
];

function getGitHash() {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'unknown';
  }
}

const webOverrides: UserConfig = {
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
};

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const gitHash = getGitHash();
  const devPort = Number(env.VITE_PORT || 8080);
  const apiProxyTarget = env.VITE_API_PROXY_TARGET || 'http://localhost:8010';

  const sharedConfig: UserConfig = {
    css: cssConfig,
    plugins: [vue(), vuetify({
      autoImport: true,
      // Vuetify's styles compiled with DIVE's v2-look settings (type scale, breakpoints).
      styles: { configFile: 'dive-common/vuetify/settings.scss' },
    })],
    resolve: {
      dedupe: ['axios', 'vue', 'vuetify'],
      alias: {
        'dive-common': resolve(__dirname, 'dive-common'),
        'vue-media-annotator': resolve(__dirname, 'src'),
        platform: resolve(__dirname, 'platform'),
      },
    },
    define: {
      'process.env': JSON.stringify({
        ...env,
        NODE_ENV: mode,
        VUE_APP_GIT_HASH: gitHash,
        VUE_APP_VERSION: packageJson.version,
      }),
    },
    server: {
      host: '0.0.0.0',
      port: Number.isFinite(devPort) ? devPort : 8080,
      strictPort: true,
      proxy: {
        '/api': {
          target: apiProxyTarget,
          secure: false,
          ws: true,
        },
        // WebSocket for Girder notifications (not under /api; see notificatonBus.ts).
        '/notifications': {
          target: apiProxyTarget,
          secure: false,
          ws: true,
        },
      },
    },
    optimizeDeps: {
      include: [
        'axios',
        'qs',
        'markdown-it',
        'js-cookie',
        'vue',
        // Vuetify 4 in dev: prebundle the overlay components together, or overlays opened
        // inside a dialog stack behind it (each chunk would get its own z-index stack).
        'vuetify/components/VOverlay',
        'vuetify/components/VDialog',
        'vuetify/components/VMenu',
        'vuetify/components/VSelect',
        'vuetify/components/VTooltip',
      ],
      // onnxruntime locates its .wasm relative to its own module URL. Pre-bundled
      // into node_modules/.vite/deps that resolves to a path the dev server
      // answers with the SPA HTML fallback, so the runtime fails to instantiate.
      // Served unbundled, the .wasm sits next to the module and loads. The
      // production build already emits it as a hashed asset either way.
      // girder_web_components is still its Vue 2 build until Phase 3; pre-bundling it
      // fails (it imports Vue 2 APIs) and takes every other dep down with it.
      exclude: ['onnxruntime-web', 'onnxruntime-web/webgpu', '@girder/components'],
    },
    build: {
      sourcemap: true,
      rollupOptions: {
        external: ['vtk.js'],
        output: {
          globals: {
            'vtk.js': 'vtkjs',
          },
        },
      },
    },
    base: '/',
    test: {
      globals: true,
      // Vuetify 4 imports its own .css per component. Node can't load those, so run
      // Vuetify through Vite, which hands CSS to vitest (empty by default: `css.include`).
      server: { deps: { inline: ['vuetify'] } },
      setupFiles: ['test/setup/vuetify.ts'],
      // girder_web_components' entry points are still Vue 2 / Vuetify 2 (Phase 3).
      alias: [{
        find: /^@girder\/components(\/src)?$/,
        replacement: resolve(__dirname, 'test/stubs/girderComponents.ts'),
      }],
      projects: [
        {
          extends: true,
          test: {
            name: 'node',
            environment: 'node',
            exclude: [...testExcludes, ...domTests],
          },
        },
        {
          extends: true,
          test: {
            name: 'dom',
            environment: 'jsdom',
            include: domTests,
            exclude: testExcludes,
          },
        },
      ],
    },
  };

  return {
    ...sharedConfig,
    ...webOverrides,
    plugins: [
      ...(sharedConfig.plugins || []),
      ...(webOverrides.plugins || []),
    ],
    resolve: {
      ...sharedConfig.resolve,
      ...webOverrides.resolve,
      alias: {
        ...(sharedConfig.resolve as UserConfig['resolve'])?.alias,
        ...(webOverrides.resolve as UserConfig['resolve'])?.alias,
      },
    },
    server: {
      ...sharedConfig.server,
      ...webOverrides.server,
    },
    build: {
      ...sharedConfig.build,
      ...webOverrides.build,
      rollupOptions: {
        ...(sharedConfig.build as UserConfig['build'])?.rollupOptions,
        ...(webOverrides.build as UserConfig['build'])?.rollupOptions,
        output: {
          ...((sharedConfig.build as UserConfig['build'])?.rollupOptions as any)?.output,
          ...((webOverrides.build as UserConfig['build'])?.rollupOptions as any)?.output,
          globals: {
            ...((((sharedConfig.build as UserConfig['build'])?.rollupOptions as any)?.output || {}).globals),
            ...((((webOverrides.build as UserConfig['build'])?.rollupOptions as any)?.output || {}).globals),
          },
        },
      },
    },
  };
});
