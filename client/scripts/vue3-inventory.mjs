#!/usr/bin/env node
/**
 * Vue 3 / Vuetify 4 migration inventory (P0-1).
 *
 * Counts the Vue 2 / Vuetify 2 patterns that the migration has to remove, over
 * src/, dive-common/ and platform/, and prints them as JSON so each work unit can
 * record a burn-down. Counts are occurrences unless the name says files.
 *
 *   node scripts/vue3-inventory.mjs            # JSON summary
 *   node scripts/vue3-inventory.mjs --files    # also list the files behind each count
 *   node scripts/vue3-inventory.mjs --table    # burn-down headline as a Markdown row
 *
 * The numbers come from regexes, not a parser: they are for tracking trends, and
 * can be a little off for unusual formatting. Keep the definitions stable so that
 * counts stay comparable between runs.
 */
import { execSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['src', 'dive-common', 'platform'];
const EXTENSIONS = /\.(vue|ts|js|scss|css)$/;

/** Components Vuetify 3/4 removed or renamed (opening tags). */
const REMOVED_COMPONENTS = [
  'v-list-item-content', 'v-list-item-icon', 'v-list-item-action', 'v-list-item-avatar',
  'v-list-item-group', 'v-list-item-action-text', 'v-subheader', 'v-simple-table',
  'v-simple-checkbox', 'v-tab-item', 'v-tabs-items', 'v-tabs-slider',
  'v-expansion-panel-header', 'v-expansion-panel-content', 'v-stepper-content',
  'v-stepper-step', 'v-stepper-items', 'v-overflow-btn', 'v-content',
];

/** Boolean props on v-* tags that Vuetify 3/4 dropped or turned into variant/size/density. */
const V2_BOOLEAN_PROPS = [
  'dense', 'outlined', 'depressed', 'small', 'x-small', 'large', 'x-large', 'tile',
  'text', 'filled', 'solo', 'shaped', 'rounded', 'flat', 'plain', 'hide-overlay',
  'offset-y', 'offset-x', 'left', 'right', 'top', 'bottom',
];

/**
 * Patterns counted over whole files. `in` picks the part of the file:
 * template (.vue <template>), script (.vue <script> + .ts/.js), style (.vue <style> + scss/css).
 */
const PATTERNS = {
  // Templates
  activatorVOnOn: { in: 'template', re: /v-on="on"/g },
  activatorVOnAny: { in: 'template', re: /v-on="[^"]*\b\w*[oO]n\b[^"]*"/g },
  activatorSlots: { in: 'template', re: /(#activator|v-slot:activator)\b/g },
  sync: { in: 'template', re: /\.sync=/g },
  // v4 drops these props (P0-15). `align` on a v-col is a plain HTML attribute, so not counted.
  vRowColAlignProps: {
    in: 'template',
    re: /<v-row\b(?:"[^"]*"|'[^']*'|[^'">])*?\s:?(?:align|justify|align-content)=|<v-col\b(?:"[^"]*"|'[^']*'|[^'">])*?\s:?(?:order|align-self)=/g,
  },
  fillHeight: { in: 'template', re: /\bfill-height\b/g },
  elevation: { in: 'template', re: /\belevation-\d+\b|\s:?elevation=/g },
  v2TextColorClasses: { in: 'template', re: /\b[a-z]+--text\b|\btext--(?:lighten|darken|primary|secondary|disabled)\b/g },
  md2TypeClasses: { in: 'template', re: /\btext-(?:caption|overline|body-[12]|subtitle-[12]|h[1-6])\b/g },
  vue3Markers: { in: 'all', re: /vue3:/g },
  // Scripts
  vueSetDelete: { in: 'script', re: /\bVue\.(?:set|delete)\(|\$(?:set|delete)\(/g },
  // Vue 2 instance events. EventBus (dive-common/utils/eventBus.ts) keeps these method
  // names on purpose, so `bus.$on(...)` calls are left out; girderRest's are GWC-owned.
  instanceEvents: { in: 'script', re: /(?<![bB]us)\.\$(?:on|off|once)\(/g },
  newVue: { in: 'script', re: /\bnew Vue\(/g },
  vueExtend: { in: 'script', re: /\bVue\.extend\(/g },
  vueUse: { in: 'script', re: /\bVue\.use\(/g },
  vuetifyGlobal: { in: 'all', re: /\$vuetify\b/g },
  scopedSlots: { in: 'all', re: /\$scopedSlots\b/g },
  listeners: { in: 'all', re: /\$listeners\b/g },
  // Styles
  deepSelectorsLegacy: { in: 'style', re: /::v-deep|\/deep\/|>>>/g },
  v2CssVars: { in: 'all', re: /var\(--v-[a-z-]+-(?:base|lighten\d|darken\d)\)/g },
};

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(path);
    return EXTENSIONS.test(entry.name) ? [path] : [];
  });
}

/** Splits a file into template / script / style text. */
function sections(path, text) {
  if (!path.endsWith('.vue')) {
    const isStyle = /\.(scss|css)$/.test(path);
    return { template: '', script: isStyle ? '' : text, style: isStyle ? text : '', all: text };
  }
  const blocks = (tag) => [...text.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))]
    .map((m) => m[1]).join('\n');
  // <template> blocks nest, so take everything from the first open to the last close.
  const start = text.indexOf('<template');
  const end = text.lastIndexOf('</template>');
  return {
    template: start >= 0 && end > start ? text.slice(start, end) : '',
    script: blocks('script'),
    style: blocks('style'),
    all: text,
  };
}

/** Opening tags of v-* components, quoted attribute values (which may hold `>`) included. */
const V_TAG = /<(v-[a-z][a-z0-9-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const ATTR_NAME = /(?:^|\s)([:@#]?[a-zA-Z][\w:.-]*)(?=[\s=/]|$)/g;

function stripQuoted(attrs) {
  return attrs.replace(/"[^"]*"|'[^']*'/g, '""');
}

function add(map, key, n = 1) {
  map[key] = (map[key] || 0) + n;
}

function addFile(map, key, file) {
  (map[key] ||= new Set()).add(file);
}

const gitSha = (() => {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: CLIENT, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim();
  } catch {
    return null;
  }
})();

const files = ROOTS.flatMap((root) => walk(join(CLIENT, root))).sort();
const components = {};
const props = {};
const patterns = Object.fromEntries(Object.keys(PATTERNS).map((k) => [k, 0]));
const patternFiles = {};
const overrideRules = {};
const vuetifyInputValueBindings = { value: 0, input: 0 };
const fileCounts = { vue: 0, spec: 0, scriptOrStyle: 0 };

files.forEach((path) => {
  const file = relative(CLIENT, path);
  const text = readFileSync(path, 'utf8');
  const parts = sections(path, text);
  if (path.endsWith('.vue')) fileCounts.vue += 1;
  else if (/\.spec\.[jt]s$/.test(path)) fileCounts.spec += 1;
  else fileCounts.scriptOrStyle += 1;

  Object.entries(PATTERNS).forEach(([name, { in: where, re }]) => {
    const n = (parts[where].match(re) || []).length;
    if (n) {
      patterns[name] += n;
      addFile(patternFiles, name, file);
    }
  });

  for (const [, tag, rawAttrs] of parts.template.matchAll(V_TAG)) {
    add(components, tag);
    const attrs = stripQuoted(rawAttrs);
    for (const [, attr] of attrs.matchAll(ATTR_NAME)) {
      if (V2_BOOLEAN_PROPS.includes(attr)) {
        add(props, attr);
        addFile(patternFiles, `prop:${attr}`, file);
      }
      if (attr === ':value' || attr === 'v-bind:value') vuetifyInputValueBindings.value += 1;
      if (attr === '@input' || attr === 'v-on:input') vuetifyInputValueBindings.input += 1;
    }
  }

  // Style rules aimed at Vuetify's own classes: the DOM and class names change in v3/v4.
  const rules = parts.style.split('\n')
    .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line) && /\.v-[a-z][a-z-]*/.test(line)).length;
  if (rules) overrideRules[file] = rules;
});

const sortDesc = (obj) => Object.fromEntries(Object.entries(obj).sort((a, b) => b[1] - a[1]));
const removedComponents = Object.fromEntries(
  REMOVED_COMPONENTS.filter((c) => components[c]).map((c) => [c, components[c]]),
);

const report = {
  measured: new Date().toISOString(),
  gitSha,
  roots: ROOTS,
  files: { total: files.length, ...fileCounts },
  headline: {
    activatorVOnOn: patterns.activatorVOnOn,
    sync: patterns.sync,
    vListItemContent: components['v-list-item-content'] || 0,
    vuetifyOverrideFiles: Object.keys(overrideRules).length,
    vuetifyOverrideRules: Object.values(overrideRules).reduce((a, b) => a + b, 0),
  },
  patterns,
  vuetifyInputValueBindings,
  removedComponents: sortDesc(removedComponents),
  v2BooleanProps: sortDesc(props),
  components: sortDesc(components),
  vuetifyOverrideFiles: sortDesc(overrideRules),
};

if (process.argv.includes('--files')) {
  report.patternFiles = Object.fromEntries(
    Object.entries(patternFiles).sort().map(([k, v]) => [k, [...v].sort()]),
  );
}

if (process.argv.includes('--table')) {
  const h = report.headline;
  const date = report.measured.slice(0, 10);
  console.log(`| ${date} | ${gitSha ?? '?'} | ${h.activatorVOnOn} | ${h.sync} | ${h.vListItemContent} | ${h.vuetifyOverrideFiles} | |`);
} else {
  console.log(JSON.stringify(report, null, 2));
}
