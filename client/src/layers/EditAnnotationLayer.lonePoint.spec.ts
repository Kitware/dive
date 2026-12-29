// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-explicit-any -- GeoJS boundary */
import geo from 'geojs';
import { ref } from 'vue';
import EditAnnotationLayer from './EditAnnotationLayer';
import Track from '../track';

beforeAll(() => (geo.util as any).mockWebglRenderer());

let layer: EditAnnotationLayer;
afterEach(() => layer.disable());

async function harness() {
  const node = document.createElement('div');
  document.body.appendChild(node);
  const map = geo.map({
    node, width: 800, height: 600, ...geo.util.pixelCoordinateParams(node, 800, 600, 800, 600).map,
  });
  layer = new EditAnnotationLayer({
    annotator: { geoViewerRef: ref(map), setCursor: vi.fn(), setImageCursor: vi.fn() },
    stateStyling: { standard: { color: '#f00' }, selected: { color: '#f00' } },
    typeStyling: ref({ color: () => '#f00', strokeWidth: () => 1, opacity: () => 1 }),
    type: 'LineString',
  } as any);
  layer.setKey('HeadTails');
  const track = new Track(1, { begin: 0, end: 0, meta: {} });
  track.setFeature({ frame: 0, keyframe: true, bounds: [50, 50, 400, 400] }, [{
    type: 'Feature', properties: { key: 'head' }, geometry: { type: 'Point', coordinates: [100, 100] },
  }]);
  const update = vi.fn(); const sync = vi.fn();
  layer.bus.$on('update:geojson', update);
  layer.bus.$on('editing-annotation-sync', sync);
  const mouse = (type: string, x: number, y: number) => map.interactor().simulateEvent(type, { map: { x, y }, button: 'left' });
  return {
    update, sync, mouse, frameData: [{ features: track.features[0], track }] as any,
  };
}

it('drags a lone head as a point, and leaves edit mode on a click elsewhere', async () => {
  const h = await harness();
  layer.setLonePoint('head', false);
  await layer.changeData(h.frameData);
  expect(layer.getMode()).toBe('editing');
  h.mouse('mousemove', 100, 100); h.mouse('mousedown', 100, 100);
  h.mouse('mousemove', 130, 110); h.mouse('mouseup', 130, 110);
  expect(h.update).toHaveBeenCalledOnce();
  const [mode, , data, , key] = h.update.mock.calls[0];
  expect([mode, data.geometry, key]).toEqual(['editing', { type: 'Point', coordinates: [130, 110] }, 'head']);
  h.mouse('mousemove', 300, 300); h.mouse('mousedown', 300, 300); h.mouse('mouseup', 300, 300);
  expect(h.update).toHaveBeenCalledOnce();
  expect(h.sync).toHaveBeenCalledWith(false);
});

it('drops a leftover first point unless the line is still being drawn', async () => {
  const h = await harness();
  layer.setLonePoint(null, true);
  await layer.changeData(h.frameData);
  expect(layer.getMode()).toBe('creation');
  h.mouse('mousemove', 200, 200); h.mouse('mousedown', 200, 200);
  layer.setLonePoint(null, true);
  expect(layer.shapeInProgress?.coordinates).toEqual([[200, 200]]);
  layer.setLonePoint('head', false);
  expect(layer.shapeInProgress).toBeNull();
});
