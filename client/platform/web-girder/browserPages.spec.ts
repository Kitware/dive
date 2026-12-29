import type { LocationType } from './store/types';
import { clampPage, getBrowserPage, setBrowserPage } from './browserPages';

const folder = (_id: string) => ({ _id, _modelType: 'folder' }) as LocationType;

describe('browser pages', () => {
  it('starts at the first page', () => {
    expect(getBrowserPage(folder('new'))).toBe(1);
    expect(getBrowserPage(null)).toBe(1);
  });

  it('remembers a page for each location', () => {
    setBrowserPage(folder('a'), 3);
    setBrowserPage(folder('b'), 2);
    setBrowserPage({ type: 'users' }, 4);
    setBrowserPage(null, 9);
    expect(getBrowserPage(folder('a'))).toBe(3);
    expect(getBrowserPage(folder('b'))).toBe(2);
    expect(getBrowserPage({ type: 'users' })).toBe(4);
    expect(getBrowserPage({ type: 'collections' })).toBe(1);
    expect(getBrowserPage(null)).toBe(1);
  });

  it('matches a location whose details have loaded since', () => {
    setBrowserPage(folder('c'), 2);
    expect(getBrowserPage({ ...folder('c'), name: 'Loaded' } as LocationType)).toBe(2);
  });

  it('clamps to the last page that exists', () => {
    expect(clampPage(3, 20, 48)).toBe(3);
    expect(clampPage(3, 20, 40)).toBe(2);
    expect(clampPage(3, 20, 5)).toBe(1);
    expect(clampPage(3, 20, 0)).toBe(1);
    expect(clampPage(3, -1, 48)).toBe(1);
  });
});
