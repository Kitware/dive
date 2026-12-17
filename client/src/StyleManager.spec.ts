import { ref } from 'vue';

import type { ThemeInstance } from 'vuetify';

import StyleManager from './StyleManager';

// StyleManager only reads the dark theme's accent color.
const vuetify = {
  theme: {
    themes: ref({
      dark: { colors: { accent: 'blue' } },
    }),
  } as unknown as ThemeInstance,
};

describe('StyleManager', () => {
  it('can updates custom colors', () => {
    const markChangesPending = vi.fn();
    const sm = new StyleManager({ markChangesPending, vuetify });
    const beforeSetColor = sm.typeStyling.value.color('foo');
    const beforeSetStrokeWidth = sm.typeStyling.value.strokeWidth('bar');
    sm.updateTypeStyle({ type: 'bar', value: { color: 'green' } });
    expect(sm.typeStyling.value.color('foo')).toBe(beforeSetColor);
    expect(sm.typeStyling.value.color('foo')).not.toBe('green');
    expect(sm.typeStyling.value.color('bar')).toBe('green');
    expect(sm.typeStyling.value.strokeWidth('bar')).toBe(beforeSetStrokeWidth);
    expect(markChangesPending.mock.calls.length).toBe(1);
  });

  it('returns custom saved colors', () => {
    const markChangesPending = vi.fn();
    const sm = new StyleManager({ markChangesPending, vuetify });
    expect(sm.getTypeStyles(ref([]))).toEqual({});
    /** Colors are deterministically generated in order */
    expect(sm.getTypeStyles(ref(['foo']))).toEqual({ foo: { color: '#ffe080' } });
  });

  it('strips shared-store provenance from dataset style saves', () => {
    const markChangesPending = vi.fn();
    const sm = new StyleManager({ markChangesPending, vuetify });
    sm.updateTypeStyle({
      type: 'seal',
      value: {
        color: 'green',
        sourceDatasetId: 'ds-1',
        sourceDatasetName: 'Sequence A',
      },
    });
    expect(sm.getTypeStyles(ref(['seal']))).toEqual({ seal: { color: 'green' } });
    expect(sm.customStyles.value.seal?.sourceDatasetName).toBe('Sequence A');
  });

  it('deletes custom styles', () => {
    const markChangesPending = vi.fn();
    const onStyleEdit = vi.fn();
    const sm = new StyleManager({ markChangesPending, vuetify, onStyleEdit });
    sm.updateTypeStyle({ type: 'bar', value: { color: 'green' } });
    sm.deleteTypeStyle('bar');
    expect(sm.customStyles.value.bar).toBeUndefined();
    expect(onStyleEdit.mock.calls.length).toBe(2);
  });

  it('renames custom styles', () => {
    const markChangesPending = vi.fn();
    const sm = new StyleManager({ markChangesPending, vuetify });
    sm.updateTypeStyle({ type: 'bar', value: { color: 'green', strokeWidth: 4 } });
    sm.renameTypeStyle('bar', 'baz');
    expect(sm.customStyles.value.bar).toBeUndefined();
    expect(sm.customStyles.value.baz).toEqual({ color: 'green', strokeWidth: 4 });
    expect(sm.typeStyling.value.color('baz')).toBe('green');
  });
});
