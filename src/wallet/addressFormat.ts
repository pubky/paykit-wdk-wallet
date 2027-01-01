// Cheap format checks for addresses typed or pasted by a user.
//
// These catch typos and the wrong network before WDK builds a transaction.
// They are not full validation: WDK and the chain still reject anything
// malformed. Mainnet formats (bc1..., 1..., 3...) are rejected on purpose,
// because this wallet only ever pays testnet addresses. So are addresses of
// the other test network: a Mutinynet build pays tb1… only, a Bitkit regtest
// build bcrt1… only (src/config/btcChain.ts), as Bitkit drops addresses
// from another network.
//
// Payment URIs (BIP-21 "bitcoin:", EIP-681 "ethereum:") are read here, once,
// for every way an address gets in: typed or pasted into Send, a
// paykitwdk://send?to=… link, or a scanned QR code
// (src/features/wallet/scan/parseScannedCode.ts). An EIP-681 token transfer
// names the token contract first and the payee in `address=`; paying the
// first address would send the tokens to the contract, where they are lost.
import { BTC_CHAIN } from '../config/btcChain';
import { AAVE_SEPOLIA_FAUCET } from '../config/chains';
import { AAVE_FAUCET_FUNDING, EVM_CHAIN } from '../config/evmChain';
import type { Chain } from './assets';

/** The build network's bech32 prefix, for messages: "tb1" or "bcrt1". */
const BTC_PREFIX = BTC_CHAIN.bech32Prefix;
/** The kind of address the build pays, for messages: "testnet" (Mutinynet, a signet) or "regtest". */
const BTC_ADDRESS_KIND = BTC_CHAIN.wdkNetwork;

/** Bech32's limit for a whole address, prefix included (BIP-173). */
const BECH32_MAX_LENGTH = 90;

/**
 * Bech32 addresses of the build's network: P2WPKH (…q…) or P2TR (…p…).
 * Mutinynet, a signet, uses testnet's tb1…; Bitkit's regtest uses bcrt1….
 * At most 90 characters in all, so the body's limit depends on the prefix.
 */
const ACTIVE_BECH32 = new RegExp(`^${BTC_PREFIX}[02-9ac-hj-np-z]{8,${BECH32_MAX_LENGTH - BTC_PREFIX.length}}$`);

/** An EVM address: 0x followed by 40 hex characters (checksum case is not checked). */
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** A bech32 address of the build's Bitcoin network (tb1… on Mutinynet, bcrt1… on Bitkit's regtest). */
export function isPayableBtcAddress(text: string): boolean {
  return ACTIVE_BECH32.test(text.trim().toLowerCase());
}

export function isEvmAddress(text: string): boolean {
  return EVM_ADDRESS.test(text.trim());
}

export function isAddressForChain(text: string, chain: Chain): boolean {
  return chain === 'bitcoin' ? isPayableBtcAddress(text) : isEvmAddress(text);
}

/** Which chain an address belongs to, if it looks like one of ours. */
export function chainOfAddress(text: string): Chain | undefined {
  if (isPayableBtcAddress(text)) return 'bitcoin';
  if (isEvmAddress(text)) return 'ethereum';
  return undefined;
}

export function sameEvmAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

// Payment URIs -------------------------------------------------------------------

/** Query parameters of `a=1&b=2`, decoded. Repeated keys keep the first value; malformed ones are skipped. */
export function parseQueryParams(query: string): Map<string, string> {
  const params = new Map<string, string>();
  for (const part of query.split('&')) {
    const [rawKey, ...rest] = part.split('=');
    if (!rawKey) continue;
    try {
      const key = decodeURIComponent(rawKey);
      if (!params.has(key)) params.set(key, decodeURIComponent(rest.join('=')));
    } catch {
      // Malformed percent-encoding: skip the parameter.
    }
  }
  return params;
}

/**
 * Contracts this wallet talks to: the build's USD₮ token, plus the Aave
 * faucet where test USD₮ comes from it (Sepolia). They hold no one's
 * money: tokens sent to them are lost, so they are never accepted as a
 * recipient.
 */
const KNOWN_CONTRACTS: { readonly addresses: readonly string[]; readonly name: string } = AAVE_FAUCET_FUNDING
  ? { addresses: [EVM_CHAIN.usdtToken, AAVE_SEPOLIA_FAUCET], name: 'the test USD₮ token or faucet contract' }
  : { addresses: [EVM_CHAIN.usdtToken], name: 'the USD₮ token contract' };

export function isKnownContract(address: string): boolean {
  return KNOWN_CONTRACTS.addresses.some((contract) => sameEvmAddress(contract, address));
}

export type PayeeResult = { ok: true; address: string } | { ok: false; message: string };

/**
 * The payee of an EIP-681 URI (the text after "ethereum:"), on the build's
 * EVM chain (11155111 on Sepolia, 42161 on Arbitrum):
 *   0x…[@<chain id>]                                 pay that address
 *   <USD₮ token>[@<chain id>]/transfer?address=0x…   pay `address=`, never the token
 * Other chain ids and other functions (approve, other tokens) are refused.
 * Amounts are ignored: the person types the amount and reviews the fee.
 */
export function payeeOfEthereumUri(rest: string): PayeeResult {
  // ethereum:[pay-]<target>[@chainId][/function][?params]
  const match = /^(?:pay-)?(0x[0-9a-fA-F]{40})(?:@(\d+))?(?:\/([A-Za-z]+))?(?:\?(.*))?$/.exec(rest.trim());
  if (!match) return { ok: false, message: 'That Ethereum code is not an address this wallet can pay.' };
  const [, target = '', chainId, fn, query = ''] = match;
  if (chainId !== undefined && chainId !== String(EVM_CHAIN.chainId)) {
    return { ok: false, message: EVM_CHAIN.wrongChainMessage };
  }
  if (fn === undefined) return { ok: true, address: target };
  if (fn !== 'transfer' || !sameEvmAddress(target, EVM_CHAIN.usdtToken)) {
    return { ok: false, message: EVM_CHAIN.unknownTokenMessage };
  }
  const payee = parseQueryParams(query).get('address') ?? '';
  return isEvmAddress(payee) ? { ok: true, address: payee } : { ok: false, message: 'That USD₮ request has no address to pay.' };
}

/**
 * The payee in pasted or scanned payment text: "bitcoin:tb1…?amount=1"
 * (BIP-21) gives the address, "ethereum:…" (EIP-681) goes through
 * payeeOfEthereumUri, and anything else is returned trimmed for the
 * address checks to judge.
 */
export function payeeOfPaymentText(text: string): PayeeResult {
  const trimmed = text.trim();
  const ethereum = /^ethereum:([\s\S]*)$/i.exec(trimmed);
  if (ethereum) return payeeOfEthereumUri(ethereum[1] ?? '');
  const bitcoin = /^bitcoin:([^?]*)/i.exec(trimmed);
  return { ok: true, address: bitcoin ? (bitcoin[1] ?? '') : trimmed };
}

/** The payee address in payment text, or the text itself if it names none (see payeeOfPaymentText). */
export function addressFromPaymentText(text: string): string {
  const payee = payeeOfPaymentText(text);
  return payee.ok ? payee.address : text.trim();
}

// Checking what someone typed into the Send screen's "To" field ----------------

export type RecipientCheck =
  | { ok: true; address: string }
  | { ok: false; reason: 'empty' | 'mainnet' | 'wrong-chain' | 'pubky' | 'unsupported' | 'contract' | 'invalid'; message: string };

/** Mainnet Bitcoin: bech32 bc1…, or base58 P2PKH (1…) and P2SH (3…). */
const BTC_MAINNET = /^(bc1[02-9ac-hj-np-z]{8,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/i;
/**
 * Testnet base58 (m…, n…, 2…) and testnet or regtest bech32 (tb1…, bcrt1…):
 * valid test Bitcoin, but only the build network's bech32 (checked first,
 * with isPayableBtcAddress) is what this wallet pays.
 */
const BTC_OTHER_TESTNET = /^([mn2][1-9A-HJ-NP-Za-km-z]{25,34}|(tb1|bcrt1)[02-9ac-hj-np-z]{8,87})$/i;
/** A Pubky key: 52 z-base32 characters, bare or after "pubky" or "pk:". */
const PUBKY_KEY = /^(pubky|pk:)?[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/;

export function isPubkyKey(text: string): boolean {
  return PUBKY_KEY.test(text.trim().toLowerCase());
}

/** The bare pubky in scanned, typed or pasted text. Undefined if it is not one. */
export function pubkyFrom(text: string): string | undefined {
  // The last 52 characters. Do not cut the prefix off: a key can itself start with "pubky".
  return isPubkyKey(text) ? text.trim().toLowerCase().slice(-52) : undefined;
}

/**
 * Is `text` an address this wallet can pay on `chain`? The message follows
 * docs/DESIGN.md: it says what is wrong and what to do. Mainnet addresses
 * are refused on purpose: this wallet only moves testnet coins. So are the
 * token and faucet contracts (money sent there is lost) and EIP-681 codes
 * for other networks.
 *
 * EVM addresses look the same on every EVM chain, so "mainnet" cannot be
 * detected from a bare 0x address; WDK sends on the build's EVM chain
 * whatever the address.
 */
export function checkRecipientAddress(text: string, chain: Chain): RecipientCheck {
  if (text.trim() === '') return { ok: false, reason: 'empty', message: 'Enter an address.' };
  const payee = payeeOfPaymentText(text);
  if (!payee.ok) return { ok: false, reason: 'unsupported', message: payee.message };
  const address = payee.address;
  if (address === '') return { ok: false, reason: 'invalid', message: 'That payment code has no address in it.' };

  if (isPubkyKey(address)) {
    return { ok: false, reason: 'pubky', message: 'That is a Pubky key, not an address. Paste a wallet address.' };
  }

  if (chain === 'bitcoin') {
    if (isPayableBtcAddress(address)) return { ok: true, address: address.toLowerCase() };
    if (isEvmAddress(address)) {
      return { ok: false, reason: 'wrong-chain', message: 'That is an Ethereum address. Choose USD₮ to send to it.' };
    }
    if (BTC_MAINNET.test(address)) {
      return { ok: false, reason: 'mainnet', message: `That is a mainnet Bitcoin address. This wallet only sends test bitcoin (${BTC_PREFIX}…).` };
    }
    if (BTC_OTHER_TESTNET.test(address)) {
      return { ok: false, reason: 'unsupported', message: `This wallet sends to ${BTC_PREFIX}… addresses only. Ask for a ${BTC_PREFIX}… address.` };
    }
    return { ok: false, reason: 'invalid', message: `That is not a Bitcoin ${BTC_ADDRESS_KIND} address. It should start with ${BTC_PREFIX}.` };
  }

  if (isEvmAddress(address)) {
    if (isKnownContract(address)) {
      return {
        ok: false,
        reason: 'contract',
        message: `That is ${KNOWN_CONTRACTS.name}, not someone's wallet. Money sent there is lost. Paste the payee's own address.`,
      };
    }
    return { ok: true, address };
  }
  if (isPayableBtcAddress(address) || BTC_MAINNET.test(address) || BTC_OTHER_TESTNET.test(address)) {
    return { ok: false, reason: 'wrong-chain', message: 'That is a Bitcoin address. Choose Bitcoin to send to it.' };
  }
  return { ok: false, reason: 'invalid', message: 'That is not an Ethereum address. It should be 0x and 40 characters.' };
}
