import { firstKeyAfterPrefix, isBefore } from '../keyRange';

const key = (...values: number[]) => new Uint8Array(values);

describe('firstKeyAfterPrefix', () => {
  it.each([
    [key(1), key(2)],
    [key(1, 2), key(1, 3)],
    [key(1, 0xff), key(2)],
    [key(1, 0xfe, 0xff, 0xff), key(1, 0xff)],
  ])('raises the last byte below 0xff: %p', (prefix, end) => {
    expect(firstKeyAfterPrefix(prefix)).toEqual(end);
  });

  it.each([[key()], [key(0xff)], [key(0xff, 0xff)]])('has no end for %p', (prefix) => {
    expect(firstKeyAfterPrefix(prefix)).toBeUndefined();
  });

  it('leaves the prefix unchanged', () => {
    const prefix = key(1, 2);
    firstKeyAfterPrefix(prefix);
    expect(prefix).toEqual(key(1, 2));
  });
});

describe('isBefore', () => {
  it.each([
    [key(), key(0), true],
    [key(1), key(1, 0), true],
    [key(0x7f), key(0x80), true],
    [key(1, 0xff), key(2), true],
    [key(2), key(1, 0xff), false],
    [key(1), key(1), false],
  ])('%p before %p: %p', (first, second, expected) => {
    expect(isBefore(first, second)).toBe(expected);
  });
});
