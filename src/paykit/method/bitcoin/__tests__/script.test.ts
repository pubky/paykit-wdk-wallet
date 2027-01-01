import { addressOfScript, scriptOf, scriptOfAddress } from '../script';

const SCRIPT = '0014751e76e8199196d454941c45d1b3a323f1433bd6';
const ADDRESS = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

it('reads and writes addresses of the build’s network', () => {
  expect(scriptOfAddress(ADDRESS)).toBe(SCRIPT);
  expect(scriptOf(ADDRESS)).toBe(SCRIPT);
  expect(addressOfScript(SCRIPT)).toBe(ADDRESS);
  expect(addressOfScript(SCRIPT, 'bcrt1')).toBe('bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080');
  expect(scriptOfAddress('bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080')).toBeUndefined();
});

it.each(['', ` ${ADDRESS}`, 'mrCDrCybB6J1vRfbwM5hemdJz73FwDBC8r', 'https://example.com'])('gives no script for "%s"', (text) => {
  expect(scriptOfAddress(text)).toBeUndefined();
  expect(() => scriptOf(text)).toThrow('P2WPKH');
});

it('makes no address of another script', () => {
  expect(() => addressOfScript(`5120${'0'.repeat(64)}`)).toThrow('P2WPKH');
});
