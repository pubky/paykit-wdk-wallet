import { SEPOLIA_USDT } from '../../../../config/chains';
import { MAX_CODE_LENGTH, parseScannedCode } from '../parseScannedCode';
import { withEvmChain } from '../../../../config/__tests__/withEnv';

const BEN = 'pubky5fpe1iozempar1row5gyyn51y4i1sir7r7eu9krab1x3i5oen1gy';
const BTC = 'tb1qx06yqnsvfwu36p0gz8ps7rfufeahnxl3m4c2v6';
const EVM = '0x83A881Ddad0F675A3d57d306F3F4E6b352b95CD0';
const CONTACT_LINK = `paykitwdk://contact?pubky=${BEN}`;
const PERSON_REFUSED = { kind: 'unsupported', message: 'That link names a person, not an address. Ask them for a Bitcoin or Ethereum address.' };

describe('parseScannedCode: people', () => {
  it('reads a pubky, with any prefix or none, as the bare key', () => {
    const contact = { kind: 'contact', pubky: BEN.slice(5) };
    expect(parseScannedCode(BEN)).toEqual(contact);
    expect(parseScannedCode(BEN.slice(5))).toEqual(contact);
    expect(parseScannedCode(`pk:${BEN.slice(5)}`)).toEqual(contact);
    expect(parseScannedCode(` ${BEN.toUpperCase()}\n`)).toEqual(contact);
  });

  it('keeps a key that itself starts with "pubky"', () => {
    const key = `pubky${BEN.slice(10)}`;
    expect(parseScannedCode(key)).toEqual({ kind: 'contact', pubky: key });
  });

  it('refuses contact links, whatever they hold', () => {
    expect(parseScannedCode(CONTACT_LINK).kind).toBe('unsupported');
    expect(parseScannedCode('paykitwdk://contact?pubky=nope').kind).toBe('unsupported');
  });

  it('refuses a send link to a pubky', () => {
    expect(parseScannedCode(`paykitwdk://send?to=${BEN}&asset=usdt`)).toEqual(PERSON_REFUSED);
    expect(parseScannedCode(`paykitwdk://send?to=pk:${BEN.slice(5)}`)).toEqual(PERSON_REFUSED);
  });

  it('refuses a shared message that holds a contact link and a pubky', () => {
    expect(parseScannedCode(`Ben in the test wallet:\n${CONTACT_LINK}\n${BEN}`).kind).toBe('unsupported');
  });
});

describe('parseScannedCode: payments', () => {
  it('reads Bitcoin test addresses and BIP-21 URIs, ignoring the amount', () => {
    expect(parseScannedCode(BTC)).toEqual({ kind: 'pay', to: BTC, asset: 'btc' });
    expect(parseScannedCode(`bitcoin:${BTC}?amount=0.5&label=x`)).toEqual({ kind: 'pay', to: BTC, asset: 'btc' });
  });

  it('refuses mainnet Bitcoin with the reason', () => {
    const result = parseScannedCode('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq');
    expect(result).toEqual({ kind: 'unsupported', message: expect.stringMatching(/mainnet/) });
  });

  it('reads Ethereum addresses and EIP-681 URIs on Sepolia', () => {
    expect(parseScannedCode(EVM)).toEqual({ kind: 'pay', to: EVM, asset: 'usdt' });
    expect(parseScannedCode(`ethereum:${EVM}`)).toEqual({ kind: 'pay', to: EVM, asset: 'usdt' });
    expect(parseScannedCode(`ethereum:${EVM}@11155111`)).toEqual({ kind: 'pay', to: EVM, asset: 'usdt' });
  });

  it('refuses other Ethereum networks', () => {
    expect(parseScannedCode(`ethereum:${EVM}@1`)).toEqual({ kind: 'unsupported', message: expect.stringMatching(/another Ethereum network/) });
  });

  it('pays the payee of a USD₮ transfer request, never the token contract', () => {
    expect(parseScannedCode(`ethereum:${SEPOLIA_USDT}@11155111/transfer?address=${EVM}&uint256=1000000`)).toEqual({
      kind: 'pay',
      to: EVM,
      asset: 'usdt',
    });
    expect(parseScannedCode(`ethereum:0x1111111111111111111111111111111111111111@11155111/transfer?address=${EVM}`).kind).toBe(
      'unsupported',
    );
    expect(parseScannedCode(`ethereum:${SEPOLIA_USDT}@11155111/approve?address=${EVM}`).kind).toBe('unsupported');
  });

  it('reads paykitwdk://send links to an address', () => {
    expect(parseScannedCode(`paykitwdk://send?to=${EVM}&asset=usdt`)).toEqual({ kind: 'pay', to: EVM, asset: 'usdt' });
    expect(parseScannedCode(`paykitwdk://send?to=${encodeURIComponent(BTC)}`)).toEqual({ kind: 'pay', to: BTC, asset: 'btc' });
    expect(parseScannedCode(`paykitwdk://send?to=${BTC}&asset=usdt`).kind).toBe('unsupported');
    expect(parseScannedCode('paykitwdk://send?to=somewhere').kind).toBe('unsupported');
  });
});

describe('parseScannedCode: everything else', () => {
  it('refuses other links, text, empty and oversized codes', () => {
    expect(parseScannedCode('paykitwdk://you').kind).toBe('unsupported');
    expect(parseScannedCode('https://example.com').kind).toBe('unsupported');
    expect(parseScannedCode('hello')).toEqual({ kind: 'unsupported', message: "This code isn't a test-network payment address or a pubky." });
    expect(parseScannedCode('  \n ').kind).toBe('unsupported');
    expect(parseScannedCode(`bitcoin:${BTC}?label=${'x'.repeat(MAX_CODE_LENGTH)}`)).toEqual({ kind: 'unsupported', message: expect.stringMatching(/too long/) });
  });

  it('strips control characters around the code', () => {
    expect(parseScannedCode(`\u0000${BTC}\u0007`)).toEqual({ kind: 'pay', to: BTC, asset: 'btc' });
  });
});

describe('parseScannedCode and contracts', () => {
  it('never pays the token or faucet contract', () => {
    expect(parseScannedCode(SEPOLIA_USDT).kind).toBe('unsupported');
    expect(parseScannedCode(`ethereum:${SEPOLIA_USDT}@11155111`).kind).toBe('unsupported');
    expect(parseScannedCode(`paykitwdk://send?to=${SEPOLIA_USDT}`).kind).toBe('unsupported');
  });
});

describe("parseScannedCode and Bitkit's USD₮ code on an Arbitrum fork build", () => {
  const USDT0 = '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9';
  const BITKIT_CODE = `ethereum:${USDT0}@42161/transfer?address=${EVM}`;
  const fork = withEvmChain('arbitrum-fork', () => jest.requireActual<typeof import('../parseScannedCode')>('../parseScannedCode'));

  it('pays the address in it on Arbitrum', () => {
    expect(fork.parseScannedCode(BITKIT_CODE)).toEqual({ kind: 'pay', to: EVM, asset: 'usdt' });
  });

  it('refuses it on Sepolia', () => {
    expect(parseScannedCode(BITKIT_CODE)).toEqual({ kind: 'unsupported', message: expect.stringMatching(/another Ethereum network/) });
  });

  it('never pays the USD₮0 contract itself', () => {
    expect(fork.parseScannedCode(USDT0).kind).toBe('unsupported');
    expect(fork.parseScannedCode(`ethereum:${USDT0}@42161`).kind).toBe('unsupported');
  });
});

describe('the not-supported message per build', () => {
  const load = () => jest.requireActual<typeof import('../parseScannedCode')>('../parseScannedCode');
  const TEST_MESSAGE = "This code isn't a test-network payment address or a pubky.";

  it('says test network on the local fork, as on Sepolia', () => {
    expect(withEvmChain('arbitrum-fork', load).parseScannedCode('hello')).toEqual({ kind: 'unsupported', message: TEST_MESSAGE });
  });
});
