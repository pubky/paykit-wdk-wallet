// The proof of a USD₮ payment: the account that sent the tokens signs "this
// transfer is the payment of payer P to payee Q" as EIP-712 typed data.
// Spec: paykit-rs specs/usdt-payment-proofs.md.
//
// Why a signature: anyone can see a transfer to a known address and claim it.
// The payee rebuilds the signed text from the two pubkys that Paykit gives it,
// never from the proof, and compares the signer with the transfer's sender.
//
// The spec is for Arbitrum One. This app puts its own chain ID and endpoint ID
// in the same places, so a proof for one network is worth nothing on another.
//
// The hashing is standard EIP-712 for these two fixed structs, on audited
// primitives. Tests check it against the spec's vectors and against ethers.
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { Signature } from '@noble/secp256k1';

import { isLowercaseEvmHash32 } from '../../../wallet/txid';

// The proof message --------------------------------------------------------------

const PROOF_TYPE = 'erc20-transfer-eip712';
const SIGNATURE = /^0x[0-9a-f]{130}$/;
const MAX_LOG_INDEX = 4_294_967_295;

/** The JSON object that the payer sends. Every member is text with one spelling. */
export type UsdtProof = {
  type: string;
  chain_id: string;
  transaction_hash: string;
  /** The transfer's position in the receipt's `logs`. Not the RPC's `logIndex`, which counts in the block. */
  receipt_log_index: string;
  signature: string;
};

/** One transfer: an entry in the logs of one transaction. */
export type TransferPosition = Pick<UsdtProof, 'transaction_hash' | 'receipt_log_index'>;

export function createProof(chainId: number, transfer: TransferPosition, signature: string): UsdtProof {
  return { type: PROOF_TYPE, chain_id: String(chainId), ...transfer, signature };
}

/** Undefined unless every member is there and spelled as the spec says. Does not check the signature. */
export function readProof(proof: unknown, chainId: number): UsdtProof | undefined {
  if (!proof || typeof proof !== 'object') return undefined;
  const { type, chain_id, transaction_hash, receipt_log_index, signature } = proof as Record<keyof UsdtProof, unknown>;
  if (type !== PROOF_TYPE || chain_id !== String(chainId)) return undefined;
  if (!isLowercaseEvmHash32(transaction_hash) || !isLogIndex(receipt_log_index)) return undefined;
  if (typeof signature !== 'string' || !SIGNATURE.test(signature)) return undefined;
  return { type, chain_id, transaction_hash, receipt_log_index, signature };
}

/** Names the transfer, whoever claims it. Never change it: Paykit finds credited payments by these bytes. */
export function settlementIdOf(proof: UsdtProof): Uint8Array {
  return utf8ToBytes(`${proof.chain_id}:${proof.transaction_hash}:${proof.receipt_log_index}`);
}

function isLogIndex(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) && Number(value) <= MAX_LOG_INDEX;
}

// The signed text ---------------------------------------------------------------

const DOMAIN_NAME = 'Paykit ERC20 Payment';
const DOMAIN_VERSION = '1';
/** Stands in the fields that only Paykit 0.1 used, so that neither version accepts the other's signatures. */
const PAYKIT_VERSION = 'paykit-v0.2';

export type Erc20RequestBinding = {
  /** Pubkys as bare z-base-32. */
  payer: string;
  payee: string;
  paymentAppId: string;
  paymentRequestId: string;
  paymentReference: string;
  paymentEndpointIdentifier: string;
  periodStartsAt: string;
  periodEndsAt: string;
  conversionQuoteId: string;
};

export type Erc20PaymentMessage = {
  transactionHash: string;
  receiptLogIndex: string;
  request: Erc20RequestBinding;
};

/** The typed data in the shape WDK's `signTypedData({ domain, types, message })` takes (ethers style: no EIP712Domain in `types`). */
export type Erc20PaymentTypedData = {
  domain: { name: string; version: string; chainId: number };
  types: typeof ERC20_PAYMENT_TYPES;
  message: Erc20PaymentMessage;
};

export const ERC20_PAYMENT_TYPES = {
  Erc20Payment: [
    { name: 'transactionHash', type: 'bytes32' },
    { name: 'receiptLogIndex', type: 'uint256' },
    { name: 'request', type: 'RequestBinding' },
  ],
  RequestBinding: [
    { name: 'payer', type: 'string' },
    { name: 'payee', type: 'string' },
    { name: 'paymentAppId', type: 'string' },
    { name: 'paymentRequestId', type: 'string' },
    { name: 'paymentReference', type: 'string' },
    { name: 'paymentEndpointIdentifier', type: 'string' },
    { name: 'periodStartsAt', type: 'string' },
    { name: 'periodEndsAt', type: 'string' },
    { name: 'conversionQuoteId', type: 'string' },
  ],
};

const BINDING_FIELDS = ERC20_PAYMENT_TYPES.RequestBinding.map((field) => field.name) as (keyof Erc20RequestBinding)[];

export function erc20PaymentTypedData(chainId: number, message: Erc20PaymentMessage): Erc20PaymentTypedData {
  return {
    domain: { name: DOMAIN_NAME, version: DOMAIN_VERSION, chainId },
    types: ERC20_PAYMENT_TYPES,
    message,
  };
}

/** What the payer's account signs about its transfer. */
export function transferStatement(
  chain: { chainId: number; endpointId: string },
  parties: { payer: string; payee: string },
  transfer: TransferPosition,
): Erc20PaymentTypedData {
  return erc20PaymentTypedData(chain.chainId, {
    transactionHash: transfer.transaction_hash,
    receiptLogIndex: transfer.receipt_log_index,
    request: {
      payer: parties.payer,
      payee: parties.payee,
      paymentAppId: PAYKIT_VERSION,
      paymentRequestId: PAYKIT_VERSION,
      paymentReference: PAYKIT_VERSION,
      paymentEndpointIdentifier: chain.endpointId,
      periodStartsAt: '',
      periodEndsAt: '',
      conversionQuoteId: '',
    },
  });
}

/**
 * The signing guard: true only for exactly our proof's domain and types.
 * The wallet refuses to sign anything else with this method.
 */
export function isErc20PaymentTypedData(value: unknown, chainId: number): value is Erc20PaymentTypedData {
  if (!value || typeof value !== 'object') return false;
  const { domain, types, message } = value as Partial<Erc20PaymentTypedData>;
  if (!domain || !types || !message) return false;
  const domainKeys = Object.keys(domain).sort().join(',');
  if (domainKeys !== 'chainId,name,version') return false;
  if (domain.name !== DOMAIN_NAME || domain.version !== DOMAIN_VERSION || domain.chainId !== chainId) return false;
  if (JSON.stringify(types) !== JSON.stringify(ERC20_PAYMENT_TYPES)) return false;
  if (!isLowercaseEvmHash32(message.transactionHash) || !isLogIndex(message.receiptLogIndex)) return false;
  const request = message.request as Record<string, unknown> | undefined;
  return !!request && BINDING_FIELDS.every((field) => typeof request[field] === 'string');
}

// EIP-712 encoding ---------------------------------------------------------------

function uint256(value: bigint): Uint8Array {
  return hexToBytes(value.toString(16).padStart(64, '0'));
}

// encodeType: the primary type, then referenced types in alphabetical order.
const REQUEST_BINDING_TYPE = `RequestBinding(${ERC20_PAYMENT_TYPES.RequestBinding.map((f) => `${f.type} ${f.name}`).join(',')})`;
const ERC20_PAYMENT_TYPE = `Erc20Payment(${ERC20_PAYMENT_TYPES.Erc20Payment.map((f) => `${f.type} ${f.name}`).join(',')})${REQUEST_BINDING_TYPE}`;
const DOMAIN_TYPE = 'EIP712Domain(string name,string version,uint256 chainId)';

function domainSeparator(chainId: number): Uint8Array {
  return keccak_256(
    concatBytes(keccak_256(DOMAIN_TYPE), keccak_256(DOMAIN_NAME), keccak_256(DOMAIN_VERSION), uint256(BigInt(chainId))),
  );
}

function bindingHash(binding: Erc20RequestBinding): Uint8Array {
  return keccak_256(concatBytes(keccak_256(REQUEST_BINDING_TYPE), ...BINDING_FIELDS.map((field) => keccak_256(binding[field]))));
}

function messageHash(message: Erc20PaymentMessage): Uint8Array {
  return keccak_256(
    concatBytes(
      keccak_256(ERC20_PAYMENT_TYPE),
      hexToBytes(message.transactionHash.slice(2)),
      uint256(BigInt(message.receiptLogIndex)),
      bindingHash(message.request),
    ),
  );
}

/** The 32-byte digest an EIP-712 signer signs: keccak256(0x1901 ‖ domainSeparator ‖ hashStruct(message)). */
export function erc20PaymentDigest(typedData: Erc20PaymentTypedData): string {
  const prefix = new Uint8Array([0x19, 0x01]);
  const signed = concatBytes(prefix, domainSeparator(typedData.domain.chainId), messageHash(typedData.message));
  return `0x${bytesToHex(keccak_256(signed))}`;
}

/** The Ethereum address (lowercase) that made `signature` over the typed data, or undefined if it is not a valid proof signature. */
export function erc20PaymentSigner(typedData: Erc20PaymentTypedData, signature: string): string | undefined {
  // The spec fixes the format: lowercase 0x-hex r ‖ s ‖ v, v 27 or 28, low s.
  if (!SIGNATURE.test(signature)) return undefined;
  if (!isLowercaseEvmHash32(typedData.message.transactionHash) || !isLogIndex(typedData.message.receiptLogIndex)) return undefined;
  const bytes = hexToBytes(signature.slice(2));
  const v = bytes[64];
  if (v !== 27 && v !== 28) return undefined;
  try {
    const compact = Signature.fromCompact(bytes.slice(0, 64));
    if (compact.hasHighS()) return undefined;
    const point = compact.addRecoveryBit(v - 27).recoverPublicKey(erc20PaymentDigest(typedData).slice(2));
    const publicKey = point.toRawBytes(false).slice(1);
    return `0x${bytesToHex(keccak_256(publicKey).slice(12))}`;
  } catch {
    return undefined;
  }
}
