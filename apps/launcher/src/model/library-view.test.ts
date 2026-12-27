import { describe, expect, it } from 'vitest';
import { parseLibraryPlace, type LibraryPlace } from './library-view';

const place: LibraryPlace = {
  query: 'eye',
  filter: 'own',
  sort: 'name',
  view: 'expanded',
  scroll: 120,
};

describe('library place', () => {
  it('survives a round trip', () => {
    expect(parseLibraryPlace(JSON.stringify(place))).toEqual(place);
  });

  it('drops what is not a place', () => {
    expect(parseLibraryPlace(null)).toBeNull();
    expect(parseLibraryPlace('{')).toBeNull();
    expect(parseLibraryPlace('1')).toBeNull();
    expect(parseLibraryPlace(JSON.stringify({ ...place, filter: 'x' }))).toBeNull();
    expect(parseLibraryPlace(JSON.stringify({ ...place, query: 3 }))).toBeNull();
  });

  it('repairs a bad view or scroll', () => {
    expect(parseLibraryPlace(JSON.stringify({ ...place, view: 'x', scroll: -4 }))).toEqual({
      ...place,
      view: 'grid',
      scroll: 0,
    });
  });
});
