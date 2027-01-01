import { SEPOLIA_USDT } from '../../../../config/chains';
import { ERC20_TRANSFER_TOPIC, erc20TransferFromLog, findErc20TransferLog } from '../transferLog';

const FROM = '0x83a881ddad0f675a3d57d306f3f4e6b352b95cd0';
const TO = '0x6620afba9eb4ae3ca540ce715420ffeb70ba3b0a';
const pad = (address: string) => `0x${'0'.repeat(24)}${address.slice(2)}`;
const log = {
  address: SEPOLIA_USDT,
  topics: [ERC20_TRANSFER_TOPIC, pad(FROM), pad(TO)],
  data: `0x${(5_000_000).toString(16).padStart(64, '0')}`,
};
const transfer = { token: SEPOLIA_USDT.toLowerCase(), from: FROM, to: TO, amount: 5_000_000n };

it('reads a Transfer event, and nothing else', () => {
  expect(erc20TransferFromLog(log)).toEqual(transfer);
  expect(erc20TransferFromLog({ ...log, topics: [log.topics[0]!] })).toBeUndefined();
  expect(erc20TransferFromLog(undefined)).toBeUndefined();
});

it.each(['0x', '0x4c4b40', log.data.slice(0, -1), `${log.data}0`, `${log.data}${'0'.repeat(64)}`])(
  'refuses data that is not exactly one word: %s',
  (data) => {
    expect(erc20TransferFromLog({ ...log, data })).toBeUndefined();
  },
);

it('finds ours by its position in the receipt', () => {
  const approval = { ...log, topics: ['0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925', pad(FROM), pad(TO)] };
  expect(findErc20TransferLog([approval, log], { ...transfer, token: SEPOLIA_USDT })).toBe(1);
  expect(findErc20TransferLog([log], { ...transfer, amount: 1n })).toBeUndefined();
});
