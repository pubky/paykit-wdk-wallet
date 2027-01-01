import { isEvmHash32, isLowercaseEvmHash32 } from '../evmHash';

const HASH = `0x${'ab'.repeat(32)}`;

it('accepts hex digits in either case after a lowercase 0x for block hashes', () => {
  expect(isEvmHash32(HASH)).toBe(true);
  expect(isEvmHash32(`0x${'AB'.repeat(32)}`)).toBe(true);
  expect(isEvmHash32(HASH.toUpperCase())).toBe(false);
});

it('accepts lowercase only for proofs', () => {
  expect(isLowercaseEvmHash32(HASH)).toBe(true);
  expect(isLowercaseEvmHash32(`0x${'AB'.repeat(32)}`)).toBe(false);
  expect(isLowercaseEvmHash32(HASH.toUpperCase())).toBe(false);
});

it('refuses anything that is not 0x and 64 hex digits', () => {
  const bare = 'ab'.repeat(32);
  for (const bad of [bare, HASH.slice(0, -1), `${HASH}a`, `${HASH.slice(0, -1)}g`, ` ${HASH}`, `0x${'ab'.repeat(65)}`, '', 7, undefined, null, [HASH]]) {
    expect(isEvmHash32(bad)).toBe(false);
    expect(isLowercaseEvmHash32(bad)).toBe(false);
  }
});
