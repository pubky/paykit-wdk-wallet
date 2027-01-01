import { openBackup, sealBackup } from '../sealedFile';

jest.mock('expo-crypto', () => ({
  getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(bytes),
}));

const SECRET = new Uint8Array(32).fill(1);
const TEXT = '{"name":"Zoë 🍜"}';
const UNUSABLE = expect.objectContaining({ failure: 'backup-unusable' });

it('opens what it sealed, with the same secret', () => {
  const file = sealBackup(SECRET, 'ana', TEXT);
  expect(openBackup(new Uint8Array(32).fill(1), 'ana', file)).toBe(TEXT);
});

it('still opens a file of version 1', () => {
  // Backups outlive the app version that made them, so this file must always open.
  const file = Buffer.from(
    '01070707070707070707070707070707070707070707070707844539a457791f66be6ace553f6aac05072c77b821b81c87de43bbfa8beacb1a72250c69',
    'hex',
  );
  expect(openBackup(SECRET, 'ana', new Uint8Array(file))).toBe(TEXT);
});

it('does not show the text, and seals it differently each time', () => {
  const file = sealBackup(SECRET, 'ana', TEXT);
  expect(Buffer.from(file).includes('name')).toBe(false);
  expect(sealBackup(SECRET, 'ana', TEXT)).not.toEqual(file);
});

it('refuses another secret and another public key', () => {
  const file = sealBackup(SECRET, 'ana', TEXT);
  expect(() => openBackup(new Uint8Array(32).fill(2), 'ana', file)).toThrow(UNUSABLE);
  expect(() => openBackup(SECRET, 'ben', file)).toThrow(UNUSABLE);
});

it('refuses a file with any byte changed, an unknown version included, or cut short', () => {
  const file = sealBackup(SECRET, 'ana', TEXT);
  for (let index = 0; index < file.length; index += 1) {
    const changed = file.slice();
    changed[index]! ^= 1;
    expect(() => openBackup(SECRET, 'ana', changed)).toThrow(UNUSABLE);
    expect(() => openBackup(SECRET, 'ana', file.slice(0, index))).toThrow(UNUSABLE);
  }
});
