// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-explicit-any -- GeoJS boundary double */
import { ref } from 'vue';
import EditAnnotationLayer from './EditAnnotationLayer';

vi.mock('geojs', () => ({
  default: {
    event: {
      mouseclick: 'mouseclick',
      actiondown: 'actiondown',
      actionup: 'actionup',
      annotation: { edit_action: 'edit_action', state: 'state', select_edit_handle: 'select_edit_handle' },
    },
  },
}));

type Handler = (event: any) => void;

const square: GeoJSON.Position[] = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]];
const hole: GeoJSON.Position[] = [[80, 5], [90, 5], [90, 15], [80, 5]];
const box = (x1: number, y1: number, x2: number, y2: number) => [
  { x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 },
];
const rightSide = box(70, -10, 110, 110);
const topLeft = box(-10, -10, 10, 10);

async function harness(type: 'Polygon' | 'LineString' = 'Polygon') {
  const handlers = new Map<string, Handler[]>();
  let mode: string | null = null;
  let annotation: any;
  const featureLayer: any = {
    annotations: () => (annotation ? [annotation] : []),
    mode: (value?: string | null) => {
      if (value !== undefined) mode = value;
      return mode;
    },
    _handleMouseClick: vi.fn(),
    geoOn: (name: string, fn: (e: any) => void) => {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
    },
    geoOff: vi.fn(),
    removeAllAnnotations: () => { annotation = undefined; },
    draw: vi.fn(),
    features: () => [],
    geojson: (feature: GeoJSON.Feature) => {
      annotation = {
        state: () => 'edit',
        layer: () => featureLayer,
        geojson: () => feature,
        options: () => [],
        style: vi.fn(),
        editHandleStyle: vi.fn(),
        highlightStyle: vi.fn(),
      };
    },
  };
  const arrow: any = { style: vi.fn(), draw: vi.fn(), data: () => arrow };
  const map = {
    createLayer: (kind: string) => (kind === 'annotation' ? featureLayer : { createFeature: () => arrow }),
    interactor: () => ({ mouse: () => ({ buttons: { left: false } }), retriggerMouseMove: vi.fn() }),
    gcsToDisplay: (p: any) => p,
  };
  const layer = new EditAnnotationLayer({
    type,
    annotator: { geoViewerRef: ref(map), setCursor: vi.fn(), setImageCursor: vi.fn() },
    stateStyling: { standard: { color: '#0f0' }, selected: { color: '#0f0' } },
    typeStyling: ref({ color: () => '#0f0' }),
  } as any);
  const geometry = type === 'Polygon'
    ? { type, coordinates: [square, hole] } : { type, coordinates: square };
  const load = () => layer.changeData([{
    features: { bounds: [0, 0, 100, 100], geometry: { features: [{ geometry, properties: { key: '' } }] } },
  }] as any);
  await load();
  const selected = vi.fn();
  layer.bus.$on('update:selectedIndices', selected);
  const trigger = (name: string, event: any) => handlers.get(name)!.forEach((fn) => fn(event));
  return {
    layer, load, selected, trigger, featureLayer, annotation: () => annotation,
  };
}

it('selects and highlights the outer vertices inside the lasso', async () => {
  const { layer, selected } = await harness();
  expect(layer.selectVerticesInRing(rightSide)).toBe(true);
  expect(selected).toHaveBeenLastCalledWith([1, 2], '');
  const { strokeColor } = layer.editHandleStyle() as any;
  // Handles alternate vertex, edge, vertex, ...
  expect([0, 1, 2, 3, 4, 5, 6].filter((i) => strokeColor({}, i) === '#FF0000')).toEqual([2, 4]);
});

it('replaces the selection, or extends it when adding', async () => {
  const { layer, selected } = await harness();
  layer.selectVerticesInRing(rightSide);
  layer.selectVerticesInRing(topLeft, true);
  expect(selected).toHaveBeenLastCalledWith([0, 1, 2], '');
  layer.selectVerticesInRing(topLeft);
  expect(selected).toHaveBeenLastCalledWith([0], '');
});

it('keeps a clicked vertex when adding to it', async () => {
  const { layer, selected } = await harness();
  layer.selectedHandleIndex = 6;
  layer.selectVerticesInRing(topLeft, true);
  expect(selected).toHaveBeenLastCalledWith([0, 3], '');
  expect(layer.selectedHandleIndex).toBe(-1);
});

it('stays on the polygon when the lasso catches no points', async () => {
  const { layer, selected } = await harness();
  expect(layer.selectVerticesInRing(box(40, 40, 60, 60))).toBe(true);
  expect(selected).toHaveBeenLastCalledWith([], '');
});

it('leaves the lasso to track selection unless a polygon is being edited', async () => {
  expect((await harness('LineString')).layer.selectVerticesInRing(rightSide)).toBe(false);
  const { layer } = await harness();
  layer.disable();
  expect(layer.selectVerticesInRing(rightSide)).toBe(false);
});

describe('clears the lassoed points', () => {
  it.each([
    ['another shape loads', (h: any) => h.load()],
    ['editing ends', (h: any) => h.layer.disable()],
    ['the user clicks elsewhere', (h: any) => h.trigger('mouseclick', { buttonsDown: { left: true }, geo: { x: 300, y: 300 } })],
    ['a drag changes the polygon', (h: any) => h.trigger('edit_action', { annotation: h.annotation(), action: 'actionup' })],
  ])('when %s', async (_, act) => {
    const h = await harness();
    h.layer.selectVerticesInRing(rightSide);
    await act(h);
    expect(h.selected).toHaveBeenLastCalledWith([], '');
    expect(h.layer.lassoedHandles.size).toBe(0);
  });
});
