// What a scanned (or pasted) code means, and where it should take you.
//
//   tb1… or bitcoin:tb1…?amount=…                       -> Send Bitcoin
//     (the build's prefix: tb1… on Mutinynet, bcrt1… on Bitkit's regtest;
//     src/config/btcChain.ts)
//   0x… or ethereum:0x…[@<chain>]                       -> Send USD₮
//   ethereum:<USD₮ token>@<chain>/transfer?address=0x…  -> Send USD₮ to that address
//     (the build's EVM chain id: 11155111 on Sepolia, 42161 on Arbitrum;
//     src/config/evmChain.ts)
//   paykitwdk://send?to=<address>&asset=…               -> Send
//
// A QR code is untrusted input: anyone can print one. So this parser
// accepts only those shapes, refuses everything else with a plain message,
// caps the length, and never treats a token contract as a recipient (an
// EIP-681 token transfer names the token first and the payee in
// `address=`). Amounts in payment URIs are ignored: the person types the
// amount and reviews the fee before anything is sent.
//
// Codes for a person (a pubky, pk:<key>, a paykitwdk://contact link, or a
// send link to a pubky) get their own refusal: this wallet pays addresses.
//
// It only checks shapes: Send re-checks addresses against the chosen asset.
// Pure; unit tested.
import {
  checkRecipientAddress,
  isPayableBtcAddress,
  isEvmAddress,
  isKnownContract,
  parseQueryParams,
  payeeOfEthereumUri,
} from '../../../wallet/addressFormat';

export type ScannedCode =
  /** Pay: open Send with the address `to` filled in. */
  | { kind: 'pay'; to: string; asset: 'btc' | 'usdt' }
  | { kind: 'unsupported'; message: string };

/** Longer than any payment link or URI this app reads. */
export const MAX_CODE_LENGTH = 2048;

const NOT_SUPPORTED = "This code isn't a test-network payment address.";
const PERSON_NOT_SUPPORTED = 'That code names a person, not an address. Ask them for a Bitcoin or Ethereum address.';

function unsupported(message = NOT_SUPPORTED): ScannedCode {
  return { kind: 'unsupported', message };
}

/** A Pubky key, with or without the "pubky" or "pk:" prefix. */
function isPubky(text: string): boolean {
  const check = checkRecipientAddress(text.replace(/^pk:/i, ''), 'bitcoin');
  return !check.ok && check.reason === 'pubky';
}

/** A paykitwdk://send link: `to` must be one of our addresses. */
function parseSendLink(query: string): ScannedCode {
  const params = parseQueryParams(query);
  const to = params.get('to')?.trim() ?? '';
  const asset = params.get('asset');
  if (isPubky(to)) return unsupported(PERSON_NOT_SUPPORTED);
  if (isPayableBtcAddress(to)) return asset === 'usdt' ? unsupported('That link asks for USD₮ but holds a Bitcoin address.') : { kind: 'pay', to, asset: 'btc' };
  if (isEvmAddress(to) && isKnownContract(to)) return unsupported("That link pays a token contract, not someone's wallet.");
  if (isEvmAddress(to)) return asset === 'btc' ? unsupported('That link asks for Bitcoin but holds an Ethereum address.') : { kind: 'pay', to, asset: 'usdt' };
  return unsupported('That payment link has no address this wallet can pay.');
}

/** ethereum:… (EIP-681): shared with the Send screen's address check (src/wallet/addressFormat.ts). */
function parseEthereumUri(rest: string): ScannedCode {
  const payee = payeeOfEthereumUri(rest);
  if (!payee.ok) return unsupported(payee.message);
  if (isKnownContract(payee.address)) return unsupported("That code pays a token contract, not someone's wallet.");
  return { kind: 'pay', to: payee.address, asset: 'usdt' };
}

export function parseScannedCode(raw: string): ScannedCode {
  const text = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (text === '') return unsupported('That code is empty.');
  if (text.length > MAX_CODE_LENGTH) return unsupported('That code is too long to be a payment address.');

  const link = /^paykitwdk:\/\/([a-z]+)\??(.*)$/i.exec(text);
  if (link) {
    const [, route = '', query = ''] = link;
    if (route.toLowerCase() === 'contact') return unsupported(PERSON_NOT_SUPPORTED);
    if (route.toLowerCase() === 'send') return parseSendLink(query);
    return unsupported('That link is not a payment link.');
  }

  if (isPubky(text)) return unsupported(PERSON_NOT_SUPPORTED);

  const ethereum = /^ethereum:(.*)$/i.exec(text);
  if (ethereum) return parseEthereumUri(ethereum[1] ?? '');

  // bitcoin:… (BIP-21) and bare addresses. checkRecipientAddress strips the
  // URI and says why mainnet or other networks are refused.
  if (isEvmAddress(text)) return isKnownContract(text) ? unsupported("That is a token contract, not someone's wallet.") : { kind: 'pay', to: text, asset: 'usdt' };
  const btc = checkRecipientAddress(text, 'bitcoin');
  if (btc.ok) return { kind: 'pay', to: btc.address, asset: 'btc' };
  if (btc.reason === 'mainnet' || btc.reason === 'unsupported') return unsupported(btc.message);
  return unsupported();
}
