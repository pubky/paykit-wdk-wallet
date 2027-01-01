import { getAddress } from 'ethers';

import { readAddress, withChecksum } from '../address';
import vectors from './fixtures/usdt-payment-proofs.json';

it.each(vectors.payloads.map((v) => [v.name, v] as const))('reads the spec payload %s', (_name, vector) => {
  expect(readAddress(vector.payload)).toBe(vector.address ?? undefined);
});

it('publishes the checksum form, as ethers writes it', () => {
  for (let i = 1; i <= 50; i++) {
    const address = `0x${(BigInt(i) * 0xfedcba9876543210fedcba9876543210n).toString(16).padStart(40, '0')}`;
    expect(withChecksum(address)).toBe(getAddress(address));
    expect(readAddress(withChecksum(address))).toBe(address);
  }
});
