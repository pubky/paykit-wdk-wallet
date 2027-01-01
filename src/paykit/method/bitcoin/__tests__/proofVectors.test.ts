// The payee's side, against the vectors of Paykit's Bitcoin profile
// (paykit-rs v0.2.0-rc22, specs/fixtures/bitcoin-payment-proofs.json).
//
// Skipped vectors:
// - other kinds of address and Lightning: this app has no such endpoint;
// - identifier_not_covered: paymentMethod.ts chooses the rail by its identifier;
// - cases that ask for more than one confirmation: this app always asks for one;
// - a chain source of another network: BTC_CHAIN fixes the source and the
//   endpoint together, so the rail does not check it;
// - credits, and `in_time` of times: Paykit decides those, not the method.
import { hex } from '@scure/base';

import { withBtcChain } from '../../../../config/__tests__/withEnv';
import { settlementIdOf } from '../proof';
import { addressOfScript, scriptOfAddress } from '../script';
import { FakeEsplora, type FakeTransaction } from './fakeEsplora';
import vectors from './fixtures/bitcoin-payment-proofs.json';

jest.mock('../../wdkAccounts', () => ({}));

type Output = { txid: string; value_sat: number; height: number | null; block_timestamp: number | null };
type Chain = { network: string; outputs: Record<string, Output[]> } | null;

const REGTEST = 'btc-regtest-p2wpkh';
const PREFIXES: Record<string, string> = {
  'btc-bitcoin-p2wpkh': 'bc1',
  'btc-testnet-p2wpkh': 'tb1',
  'btc-signet-p2wpkh': 'tb1',
  [REGTEST]: 'bcrt1',
};
const isP2wpkh = (vector: { payment_endpoint_identifier: string }) => vector.payment_endpoint_identifier in PREFIXES;

const payloads = vectors.payloads.filter(isP2wpkh);
const settlementIds = vectors.settlement_ids.filter(isP2wpkh);
const cases = vectors.cases.filter(
  (vector) =>
    vector.payment_endpoint_identifier === REGTEST && vector.confirmations === 1 && vector.chain !== 'another_network',
);

// Paykit hands over no payload for a payment to a list's address.
const wasGivenInList = (payer: string, script: string) =>
  vectors.given.some((entry) => entry.where === 'list' && entry.to === payer && entry.script === script);
const rail = withBtcChain('bitkit-regtest', () =>
  jest.requireActual<typeof import('../bitcoinRail')>('../bitcoinRail').createBitcoinRail(wasGivenInList),
);

const realFetch = globalThis.fetch;
let esplora: FakeEsplora;
beforeEach(() => {
  esplora = new FakeEsplora();
  globalThis.fetch = esplora.fetch as never;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

/** What esplora would say about a script: its outputs by transaction, newest first. */
function setReceived(script: string, outputs: Output[]): void {
  const transactions = new Map<string, FakeTransaction>();
  for (const { txid, value_sat, height, block_timestamp } of outputs) {
    const transaction = transactions.get(txid) ?? {
      txid,
      vout: [],
      status: height === null ? { confirmed: false } : { confirmed: true, block_height: height, block_time: block_timestamp! },
    };
    transaction.vout.push({ scriptpubkey: script, value: value_sat });
    transactions.set(txid, transaction);
  }
  esplora.setHistory(addressOfScript(script, 'bcrt1'), [...transactions.values()].reverse());
}

it('runs the vectors that it says it runs', () => {
  const skipped = vectors.cases.filter((vector) => /-p2wpkh$/.test(vector.payment_endpoint_identifier) && !cases.includes(vector));
  expect(skipped.map(({ name }) => name).sort()).toEqual([
    'identifier_not_covered',
    'request_chain_source_of_another_network',
    'request_enough_confirmations',
    'request_second_payment_too_new',
    'request_too_few_confirmations',
  ]);
  expect([payloads.length, settlementIds.length, vectors.times.length]).toEqual([14, 3, 14]);
});

it.each(payloads)('payload $name: $why', ({ payment_endpoint_identifier, payload, script }) => {
  expect(scriptOfAddress(payload, PREFIXES[payment_endpoint_identifier]) ?? null).toBe(script);
});

it.each(settlementIds)('settlement ID $name: $why', ({ proof, settlement_id }) => {
  const id = settlementIdOf(proof);
  expect(id === undefined ? null : hex.encode(id)).toBe(settlement_id);
});

it.each(cases)('case $name: $why', async (vector) => {
  const chain = (vectors.chains as unknown as Record<string, Chain>)[vector.chain as string] ?? null;
  esplora.reachable = chain !== null;
  // Every address that the wallet gave out, also those without a payment.
  for (const { script } of vectors.given) {
    if (script?.startsWith('0014')) setReceived(script, chain?.outputs[script] ?? []);
  }

  const answer = rail.verify({
    payer: vector.payer,
    payee: vector.payee,
    payload: vector.payload ?? undefined,
    asset: vector.expected_amount.asset,
    amount: vector.expected_amount.value,
    requested: true,
    proof: vector.proof,
  });
  if (vector.result === 'confirmed') expect(await answer).toBe(vector.paid_at_ms);
  else if (vector.result === 'refused') expect(await answer).toBeUndefined();
  else await expect(answer).rejects.toThrow(vector.check === 4 ? 'Network request failed' : 'whole amount');
  // A refusal needs no network.
  if (vector.result === 'refused') expect(esplora.asked).toEqual([]);

  const id = rail.settlementId(vector.proof);
  expect(id === undefined ? null : hex.encode(id)).toBe(vector.settlement_id);
});

it.each(vectors.times)('time $name: $why', async ({ expected_sat, received, paid_at_ms }) => {
  const { payload, payer, payee, proof } = cases.find(({ name }) => name === 'request')!;
  setReceived(
    proof.script as string,
    received.map(({ block_timestamp, value_sat }, index) => ({
      txid: String(index).repeat(64),
      value_sat,
      height: 1_000 + index,
      block_timestamp,
    })),
  );
  const amount = `0.${String(expected_sat).padStart(8, '0')}`;
  const check = { payer, payee, payload: payload!, asset: 'btc', amount, requested: true, proof };
  expect(await rail.verify(check)).toBe(paid_at_ms);
});

it('cannot say when the record of addresses cannot be read', async () => {
  const { createBitcoinRail } = jest.requireActual<typeof import('../bitcoinRail')>('../bitcoinRail');
  const broken = createBitcoinRail(() => {
    throw new Error('the database is closed');
  });
  const { proof, payer, payee } = cases.find(({ name }) => name === 'period_current_list')!;
  const check = { payer, payee, payload: undefined, asset: 'btc', amount: '1', requested: true, proof };
  await expect(broken.verify(check)).rejects.toThrow('the database is closed');
});
