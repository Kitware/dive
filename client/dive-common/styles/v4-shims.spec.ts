/**
 * The P0-12 shims must render the Vuetify 3/4 class names exactly like the
 * Vuetify 2 classes they replace. Compile each shim and compare its
 * declarations with the installed Vuetify 2 rules.
 */
import fs from 'fs';
import path from 'path';
import * as sass from 'sass';
// @ts-expect-error: Vuetify 2 ships no types for its theme helpers
import { genStyles, parse } from 'vuetify/lib/services/theme/utils';

type Decls = Record<string, string>;

function rules(css: string): Map<string, Decls> {
  const map = new Map<string, Decls>();
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}@]+)\{([^{}]*)\}/g;
  let m = re.exec(noComments);
  while (m) {
    const decls: Decls = {};
    m[2].split(';').forEach((d) => {
      const i = d.indexOf(':');
      if (i > 0) {
        decls[d.slice(0, i).trim()] = d.slice(i + 1).trim().replace(/\s+/g, ' ');
      }
    });
    m[1].split(',').forEach((sel) => {
      map.set(sel.trim().replace(/\s+/g, ' '), decls);
    });
    m = re.exec(noComments);
  }
  return map;
}

function normalize(decls: Decls | undefined): Decls | undefined {
  if (!decls) return undefined;
  const out: Decls = {};
  Object.entries(decls).forEach(([k, v]) => {
    // ignore case, comma spacing and quote style
    out[k] = v.toLowerCase().replace(/\s*,\s*/g, ', ').replace(/"/g, '\'');
  });
  return out;
}

const vuetifyCss = rules(fs.readFileSync(require.resolve('vuetify/dist/vuetify.css'), 'utf8'));

function compile(file: string) {
  return rules(sass.compile(path.join(__dirname, file)).css);
}

describe('v4-typography-shim.scss', () => {
  const shim = compile('v4-typography-shim.scss');

  // MD3 class -> [v2 text-* class, v2 bare class]
  const mapping: [string, string, string][] = [
    ['text-body-small', 'text-caption', 'caption'],
    ['text-body-medium', 'text-body-2', 'body-2'],
    ['text-body-large', 'text-body-1', 'body-1'],
    ['text-title-medium', 'text-subtitle-1', 'subtitle-1'],
    ['text-title-small', 'text-subtitle-2', 'subtitle-2'],
    ['text-title-large', 'text-h6', 'title'],
    ['text-headline-small', 'text-h5', 'headline'],
    ['text-headline-large', 'text-h4', 'display-1'],
    ['text-display-small', 'text-h3', 'display-2'],
  ];

  it.each(mapping)('%s matches v2 %s and %s', (md3, v2, bare) => {
    const ours = normalize(shim.get(`.v-application .${md3}`));
    expect(ours).toBeDefined();
    expect(ours).toEqual(normalize(vuetifyCss.get(`.v-application .${v2}`)));
    expect(ours).toEqual(normalize(vuetifyCss.get(`.v-application .${bare}`)));
  });

  it('text-label-medium + text-uppercase matches v2 text-overline', () => {
    const ours = normalize(shim.get('.v-application .text-label-medium'));
    const { 'text-transform': transform, ...overline } = normalize(
      vuetifyCss.get('.v-application .text-overline'),
    ) as Decls;
    expect(ours).toEqual(overline);
    expect(transform).toBe('uppercase !important');
    expect(normalize(vuetifyCss.get('.v-application .text-uppercase'))).toEqual({
      'text-transform': 'uppercase !important',
    });
  });

  it('keeps v2 source order so combined classes resolve the same way', () => {
    const order = [...shim.keys()];
    const v2Order = mapping.map(([, v2]) => [...vuetifyCss.keys()].indexOf(`.v-application .${v2}`));
    const shimOrder = mapping.map(([md3]) => order.indexOf(`.v-application .${md3}`));
    const byV2 = [...mapping.keys()].sort((a, b) => v2Order[a] - v2Order[b]);
    const byShim = [...mapping.keys()].sort((a, b) => shimOrder[a] - shimOrder[b]);
    expect(byShim).toEqual(byV2);
  });
});

describe('v3-color-shim.scss', () => {
  const shim = compile('v3-color-shim.scss');
  // Vuetify 2's runtime theme stylesheet with customProperties: true
  const themeCss = rules(genStyles(parse({
    primary: '#1976D2',
    accent: '#82B1FF',
    error: '#FF5252',
    warning: '#FFC107',
    success: '#4CAF50',
  }), true));
  const v2 = (sel: string) => normalize(vuetifyCss.get(sel) || themeCss.get(sel));

  const mapping: [string, string][] = [
    ['text-grey', 'grey--text'],
    ['text-grey-lighten-1', 'grey--text.text--lighten-1'],
    ['text-orange', 'orange--text'],
    ['text-white', 'white--text'],
    ['text-primary', 'primary--text'],
    ['text-primary-lighten-3', 'primary--text.text--lighten-3'],
    ['text-primary-darken-1', 'primary--text.text--darken-1'],
    ['text-accent', 'accent--text'],
    ['text-error', 'error--text'],
    ['text-error-lighten-3', 'error--text.text--lighten-3'],
    ['text-warning', 'warning--text'],
    ['text-success', 'success--text'],
    ['bg-warning', 'warning'],
    ['bg-transparent', 'transparent'],
  ];

  it.each(mapping)('%s matches v2 %s', (v3, v2Class) => {
    const ours = normalize(shim.get(`.v-application .${v3}`));
    expect(ours).toBeDefined();
    expect(ours).toEqual(v2(`.v-application .${v2Class}`));
  });

  it.each(['light', 'dark'])('text-medium-emphasis matches v2 text--secondary (%s)', (theme) => {
    const ours = normalize(shim.get(`.theme--${theme}.v-application .text-medium-emphasis`));
    expect(ours).toBeDefined();
    expect(ours).toEqual(v2(`.theme--${theme}.v-application .text--secondary`));
  });
});
