// The payee's checks, against every `cases`, `one_credit` and `times` vector of the spec.
import type { ProofToCheck } from '../../rail';
import { UsdtRail } from '../usdtRail';
import { FakeEvmNode, type FakeChain } from './fakeEvmNode';
import vectors from './fixtures/usdt-payment-proofs.json';

jest.mock('../../../../config/evmChain', () => {
  const actual = jest.requireActual('../../../../config/evmChain');
  return { ...actual, EVM_CHAIN: actual.evmChainFromEnv('arbitrum-fork') };
});
jest.mock('@tetherto/wdk-react-native-core', () => ({ BaseAsset: class {} }));
const mockOwnAddress = jest.fn<Promise<string>, []>();
jest.mock('../../wdkAccounts', () => ({ addressAt: () => mockOwnAddress() }));

type Case = (typeof vectors.cases)[number];
type Proof = Case['proof'];
const chains = vectors.chains as unknown as Record<string, FakeChain>;
const rail = new UsdtRail();
let node: FakeEvmNode;

beforeEach(() => {
  node = new FakeEvmNode();
  node.chain = chains.current!;
  node.install();
  mockOwnAddress.mockReset().mockResolvedValue(vectors.keys.payee_address);
});
afterEach(() => jest.restoreAllMocks());

/** Vectors about something that this app does not build, or that another part decides. */
const SKIPPED: Record<string, string> = {
  one_time_request_not_final: 'this app has no finalized mode',
  one_time_request_counted_outside: 'this app counts no transfers outside Paykit, so it keeps no such record',
  one_time_request_counted_outside_unreadable: 'the same',
  another_endpoint: 'the payment method picks the rail by endpoint, so the rail never sees it',
};
const casesToRun = vectors.cases.filter(({ name }) => !(name in SKIPPED));

function checkOf(vector: Case): ProofToCheck {
  return {
    payer: vector.payer,
    payee: vector.payee,
    payload: vector.payee_address ?? undefined,
    asset: vector.expected_amount.asset,
    amount: vector.expected_amount.value,
    requested: vector.payment !== 'without_request',
    proof: vector.proof,
  };
}

/** The spec's three answers. */
async function answerTo(check: ProofToCheck): Promise<string> {
  try {
    return (await rail.verify(check)) === undefined ? 'refused' : 'confirmed';
  } catch {
    return 'not_now';
  }
}

function settlementOf(proof: unknown): string | null {
  const settlement = rail.settlementId(proof);
  return settlement ? Buffer.from(settlement).toString() : null;
}

it('skips only vectors that exist', () => {
  expect(casesToRun).toHaveLength(vectors.cases.length - Object.keys(SKIPPED).length);
  expect(vectors.cases.find(({ name }) => name === 'another_endpoint')?.payment_endpoint_identifier).not.toBe(rail.identifier);
});

describe('cases', () => {
  it.each(casesToRun.map((vector) => [vector.name, vector] as const))('%s', async (_name, vector) => {
    node.chain = chains[vector.chain]!;
    // The wallet's one address stands for what it offered. Vectors with a second one name it in the payload.
    if (vector.offered_addresses === null) mockOwnAddress.mockRejectedValue(new Error('locked'));
    const check = checkOf(vector);

    expect(await answerTo(check)).toBe(vector.result);
    expect(settlementOf(vector.proof)).toBe(vector.settlement_id);
    if (vector.result === 'confirmed') {
      expect(await rail.verify(check)).toBe(vector.paid_at_ms);
      expect(await rail.paidBy(check)).toBe(true);
    } else if (vector.result === 'refused') {
      expect(await rail.paidBy(check)).toBe(false);
    } else {
      await expect(rail.paidBy(check)).rejects.toThrow();
    }
  });
});

describe('one_credit', () => {
  const requestCheck = (proof: Proof, payer: string, payee: string): ProofToCheck => ({
    payer,
    payee,
    payload: vectors.keys.payee_address,
    asset: 'usdt',
    amount: '12.5',
    requested: true,
    proof,
  });

  it.each(vectors.one_credit.map((vector) => [vector.name, vector] as const))('%s', async (_name, vector) => {
    expect(vector.proofs.map(settlementOf)).toEqual(vector.settlement_ids);
    for (const [i, proof] of vector.proofs.entries()) {
      // A service for several payees must refuse the second one. This wallet has one identity.
      if (vector.payees[i] !== vectors.keys.payee) continue;
      expect(await answerTo(requestCheck(proof, vector.payer, vector.payees[i]!))).toBe(vector.results[i]);
    }
  });
});

// Whether the time is allowed (`in_time`) is Paykit's decision. The rail gives the exact time.
it.each(vectors.times.map((vector) => [vector.name, vector] as const))('times: %s', async (_name, vector) => {
  const request = vectors.cases[0]!;
  const [blockNumber] = Object.keys(chains.current!.blocks);
  const block = chains.current!.blocks[blockNumber!]!;
  node.chain = { ...chains.current!, blocks: { [blockNumber!]: { ...block, timestamp: `0x${vector.block_timestamp.toString(16)}` } } };
  expect(await rail.verify(checkOf(request))).toBe(vector.paid_at_ms);
});

it('asks the network nothing about a proof that it can already refuse', async () => {
  const bad = vectors.cases.filter((vector) => 'check' in vector && vector.check! <= 2 && !(vector.name in SKIPPED));
  for (const vector of bad) await rail.verify(checkOf(vector));
  expect(bad.length).toBeGreaterThan(0);
  expect(node.calls).toEqual([]);
});

it.each([
  ['the node is down', () => { throw new Error('offline'); }],
  ['the receipt cannot be read', () => ({})],
  ['the receipt is for another transaction', () => chains.current!.receipts[`0x${'2'.repeat(64)}`]],
])('cannot say while %s', async (_name, receipt) => {
  node.answers.eth_getTransactionReceipt = receipt;
  expect(await answerTo(checkOf(vectors.cases[0]!))).toBe('not_now');
});
