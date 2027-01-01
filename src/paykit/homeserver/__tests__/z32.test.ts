import { hex } from '@scure/base';

import { identityToPubky, pubkyToIdentity } from '../z32';

const PUBKY = 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy';
const IDENTITY = new Uint8Array(hex.decode('996a1a05681f92877d5a6ecf9343fba40b8573e5a35ba5773a891ddfb47f9ca6')).buffer;

it('writes an identity as its pubky, and reads it back', () => {
  expect(identityToPubky(IDENTITY)).toBe(PUBKY);
  expect(pubkyToIdentity(PUBKY)).toEqual(IDENTITY);
});

it('reads no other text', () => {
  expect(() => pubkyToIdentity('not a pubky')).toThrow();
});

it('keeps leading zeros', () => {
  expect(identityToPubky(new Uint8Array(32).buffer)).toBe('y'.repeat(52));
});
