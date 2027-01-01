import { Interface, Wallet, keccak256 } from 'ethers';

import { nonceOf, transactionHash, transferCallData } from '../transaction';

const TO = '0x6813eb9362372eef6200f3b1dbc3f819671cba69';
const wallet = new Wallet(`0x${'1'.padStart(64, '0')}`);

it('encodes the transfer as ethers does', () => {
  const token = new Interface(['function transfer(address to, uint256 amount)']);
  for (const amount of [1n, 12_500_000n, 2n ** 256n - 1n]) {
    expect(transferCallData(TO, amount)).toBe(token.encodeFunctionData('transfer', [TO, amount]));
  }
  for (const amount of [0n, -1n]) expect(() => transferCallData(TO, amount)).toThrow('above zero');
  expect(() => transferCallData(TO, 2n ** 256n)).toThrow('does not fit');
  expect(() => transferCallData('0x1', 1n)).toThrow('Not an EVM address');
});

// The lengths of the nonce, the chain ID and the whole list all change the encoding.
it.each([0, 1, 127, 128, 255, 256, 70_000])('reads nonce %d back from the signed bytes', async (nonce) => {
  for (const chainId of [1, 42_161, 11_155_111]) {
    for (const data of ['0x', transferCallData(TO, 5n), `0x${'ab'.repeat(300)}`]) {
      const raw = await wallet.signTransaction({ type: 2, chainId, to: TO, data, nonce, gasLimit: 1n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n });
      expect(nonceOf(raw)).toBe(nonce);
      expect(transactionHash(raw)).toBe(keccak256(raw));
    }
  }
});

it('refuses bytes that are no EIP-1559 transaction', async () => {
  const legacy = await wallet.signTransaction({ type: 0, chainId: 1, to: TO, nonce: 1, gasLimit: 1n, gasPrice: 1n });
  for (const raw of [legacy, '0x', '0x02', '0x02c0', 'result']) expect(() => nonceOf(raw)).toThrow();
});
