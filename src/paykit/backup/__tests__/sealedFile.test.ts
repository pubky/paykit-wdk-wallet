import { backupKeyFrom, BackupUnusableError, openBackup, sealBackup } from '../sealedFile';

jest.mock('expo-crypto', () => ({
  getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(bytes),
}));

const KEY = backupKeyFrom(new Uint8Array(32).fill(1));
const TEXT = '{"name":"Zoë 🍜"}';

it('opens what it sealed, with the key of the same secret', () => {
  const file = sealBackup(KEY, 'ana', TEXT);
  expect(openBackup(backupKeyFrom(new Uint8Array(32).fill(1)), 'ana', file)).toBe(TEXT);
});

it('still opens a file of version 1', () => {
  // Backups outlive the app version that made them, so this file must always open.
  const file = Buffer.from(
    '01070707070707070707070707070707070707070707070707844539a457791f66be6ace553f6aac05072c77b821b81c87de43bbfa8beacb1a72250c69',
    'hex',
  );
  expect(openBackup(KEY, 'ana', new Uint8Array(file))).toBe(TEXT);
});

it('does not show the text, and seals it differently each time', () => {
  const file = sealBackup(KEY, 'ana', TEXT);
  expect(Buffer.from(file).includes('name')).toBe(false);
  expect(sealBackup(KEY, 'ana', TEXT)).not.toEqual(file);
});

it('refuses another key and another public key', () => {
  const file = sealBackup(KEY, 'ana', TEXT);
  expect(() => openBackup(backupKeyFrom(new Uint8Array(32).fill(2)), 'ana', file)).toThrow(BackupUnusableError);
  expect(() => openBackup(KEY, 'ben', file)).toThrow(BackupUnusableError);
});

it('refuses a file with any byte changed, an unknown version included, or cut short', () => {
  const file = sealBackup(KEY, 'ana', TEXT);
  for (let index = 0; index < file.length; index += 1) {
    const changed = file.slice();
    changed[index]! ^= 1;
    expect(() => openBackup(KEY, 'ana', changed)).toThrow(BackupUnusableError);
    expect(() => openBackup(KEY, 'ana', file.slice(0, index))).toThrow(BackupUnusableError);
  }
});
