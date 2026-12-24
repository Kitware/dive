import { diveVuetifyOptions } from 'dive-common/vuetify/createDiveVuetify';

import type { LocationType } from '../store/types';
import dataDetailsIcon from './dataDetailsIcon';

const aliases = Object.keys(diveVuetifyOptions.icons?.aliases ?? {}).map((name) => `$${name}`);

describe('dataDetailsIcon', () => {
  it.each([
    [{ type: 'collections' }, '$collection'],
    [{ type: 'users' }, '$user'],
    [{ type: 'root' }, '$globe'],
    [{ _id: 'id', _modelType: 'collection' }, '$collection'],
    [{ _id: 'id', _modelType: 'user' }, '$user'],
    [{ _id: 'id', _modelType: 'folder' }, '$folder'],
    [{ _id: 'id', _modelType: 'item' }, '$item'],
    [undefined, '$fileMultiple'],
    [null, '$fileMultiple'],
  ] as [LocationType | null | undefined, string][])('shows %j with the %s icon', (datum, icon) => {
    expect(dataDetailsIcon(datum)).toBe(icon);
    expect(aliases).toContain(icon);
  });
});
