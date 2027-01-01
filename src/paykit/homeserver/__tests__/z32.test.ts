import { hex } from '@scure/base';

import { identityToPubky } from '../z32';

it('writes an identity as its pubky', () => {
  const identity = hex.decode('996a1a05681f92877d5a6ecf9343fba40b8573e5a35ba5773a891ddfb47f9ca6');
  expect(identityToPubky(identity.buffer as ArrayBuffer)).toBe(
    'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy',
  );
});

it('keeps leading zeros', () => {
  expect(identityToPubky(new Uint8Array(32).buffer)).toBe('y'.repeat(52));
});
