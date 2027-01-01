// The proof against the spec's vectors (paykit-rs v0.2.0-rc22,
// specs/fixtures/usdt-payment-proofs.json, public test keys) and against ethers.
import { TypedDataEncoder, Wallet, id, verifyTypedData } from 'ethers';

import { ERC20_TRANSFER_TOPIC } from '../../../../wallet/paymentEvidence';
import {
  ERC20_PAYMENT_TYPES,
  createProof,
  erc20PaymentDigest,
  erc20PaymentSigner,
  isErc20PaymentTypedData,
  readProof,
  settlementIdOf,
  transferStatement,
} from '../proof';
import vectors from './fixtures/usdt-payment-proofs.json';

const ARBITRUM = { chainId: 42_161, endpointId: 'usdt-arbitrum-address' };
const SEPOLIA = { chainId: 11_155_111, endpointId: 'usdt-sepolia-address' };

type Signed = (typeof vectors.signed)[number];
const proofOf = (vector: Signed) => vector.payment_proof.body.proof;
const statementOf = (vector: Signed, chain = ARBITRUM) =>
  transferStatement(chain, { payer: vector.payment_proof.from, payee: vector.payment_proof.to }, proofOf(vector));
const first = vectors.signed[0]!;

describe.each(vectors.signed.map((v) => [v.payment, v] as const))('the spec vector %s', (_name, vector) => {
  const statement = statementOf(vector);

  it('gives the same typed data and digest', () => {
    expect({ domain: statement.domain, message: statement.message }).toEqual(vector.typed_data);
    expect(TypedDataEncoder.hashDomain(statement.domain)).toBe(vector.domain_separator);
    expect(TypedDataEncoder.from(ERC20_PAYMENT_TYPES).hash(statement.message)).toBe(vector.struct_hash);
    expect(erc20PaymentDigest(statement)).toBe(vector.digest);
  });

  it('recovers the signer', () => {
    expect(erc20PaymentSigner(statement, proofOf(vector).signature)).toBe(vector.signer.toLowerCase());
  });

  it('reads the proof, writes the same one and names its settlement', () => {
    const proof = readProof(proofOf(vector), ARBITRUM.chainId)!;
    const { transaction_hash, receipt_log_index, signature } = proof;
    expect(createProof(ARBITRUM.chainId, { transaction_hash, receipt_log_index }, signature)).toEqual(proofOf(vector));
    expect(Buffer.from(settlementIdOf(proof)).toString()).toBe(vector.settlement_id);
    expect(Buffer.from(settlementIdOf(proof)).toString('hex')).toBe(vector.settlement_id_hex);
  });
});

it('reads only proofs for this chain, and ignores unknown members', () => {
  const proof = proofOf(first);
  expect(readProof({ ...proof, note: 1 }, ARBITRUM.chainId)).toEqual(proof);
  expect(readProof(proof, SEPOLIA.chainId)).toBeUndefined();
  expect(readProof({ ...proof, receipt_log_index: '4294967295' }, ARBITRUM.chainId)).toBeDefined();
  for (const value of [null, undefined, 'text', 1, []]) expect(readProof(value, ARBITRUM.chainId)).toBeUndefined();
});

describe('erc20PaymentSigner', () => {
  const { signature } = proofOf(first);

  it('recovers what an ethers wallet signed, as WDK signs it', async () => {
    const wallet = Wallet.createRandom();
    const statement = statementOf(first, SEPOLIA);
    expect(erc20PaymentDigest(statement)).toBe(TypedDataEncoder.hash(statement.domain, statement.types, statement.message));
    const signed = await wallet.signTypedData(statement.domain, statement.types, statement.message);
    expect(erc20PaymentSigner(statement, signed)).toBe(wallet.address.toLowerCase());
    expect(verifyTypedData(statement.domain, statement.types, statement.message, signed)).toBe(wallet.address);
  });

  it('gives another signer for another network, payer, payee or log', () => {
    const parties = { payer: first.payment_proof.from, payee: first.payment_proof.to };
    const transfer = proofOf(first);
    const others = [
      transferStatement({ ...ARBITRUM, chainId: 1 }, parties, transfer),
      transferStatement({ ...ARBITRUM, endpointId: SEPOLIA.endpointId }, parties, transfer),
      transferStatement(ARBITRUM, { ...parties, payer: vectors.keys.other_payer }, transfer),
      transferStatement(ARBITRUM, { ...parties, payee: vectors.keys.other_payee }, transfer),
      transferStatement(ARBITRUM, parties, { ...transfer, receipt_log_index: '3' }),
    ];
    for (const statement of others) expect(erc20PaymentSigner(statement, signature)).not.toBe(first.signer.toLowerCase());
  });

  it('refuses another spelling', () => {
    const statement = statementOf(first);
    expect(erc20PaymentSigner(statement, signature.toUpperCase())).toBeUndefined();
    expect(erc20PaymentSigner(statement, signature.slice(0, -2))).toBeUndefined();
    expect(erc20PaymentSigner(statement, `${signature.slice(0, -2)}1d`)).toBeUndefined();
  });
});

it('guards signing: only our domain, types and chain', () => {
  const statement = statementOf(first);
  const { domain, message } = statement;
  const { chainId } = ARBITRUM;
  expect(isErc20PaymentTypedData(statement, chainId)).toBe(true);
  expect(isErc20PaymentTypedData(statement, SEPOLIA.chainId)).toBe(false);
  expect(isErc20PaymentTypedData({ ...statement, domain: { ...domain, name: 'USDT' } }, chainId)).toBe(false);
  expect(isErc20PaymentTypedData({ ...statement, domain: { ...domain, verifyingContract: `0x${'1'.repeat(40)}` } }, chainId)).toBe(false);
  expect(isErc20PaymentTypedData({ ...statement, types: { Permit: [{ name: 'owner', type: 'address' }] } }, chainId)).toBe(false);
  for (const receiptLogIndex of ['', '01', '-1', '1e3', ' 1', '1.0', '4294967296']) {
    expect(isErc20PaymentTypedData({ ...statement, message: { ...message, receiptLogIndex } }, chainId)).toBe(false);
  }
});

it('knows the topic of a transfer', () => {
  expect(ERC20_TRANSFER_TOPIC).toBe(id('Transfer(address,address,uint256)'));
});
