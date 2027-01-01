// Proves that tests get the real classes of the published Paykit package
// (see jest.setup.js), so our fakes cannot drift from its tags.
import {
  HomeserverError,
  HomeserverError_Tags,
  MethodError,
  MethodError_Tags,
  StorageError,
  StorageError_Tags,
  StoreWrite,
  StoreWrite_Tags,
  WalletError,
  WalletError_Tags,
} from '@synonymdev/react-native-paykit';

const bytes = (...values: number[]) => new Uint8Array(values).buffer;

describe('Paykit bindings under Jest', () => {
  it('construct store writes', () => {
    const write = new StoreWrite.Put({ key: bytes(1), value: bytes(2, 3) });
    expect(StoreWrite.instanceOf(write)).toBe(true);
    expect(write.tag).toBe(StoreWrite_Tags.Put);
    expect(new Uint8Array(write.inner.value)).toEqual(new Uint8Array([2, 3]));
  });

  it.each([
    ['StorageError', StorageError, new StorageError.Full(), StorageError_Tags.Full],
    ['HomeserverError', HomeserverError, new HomeserverError.TooLarge({ limit: 5n }), HomeserverError_Tags.TooLarge],
    ['MethodError', MethodError, new MethodError.NotSubmitted({ reason: 'test' }), MethodError_Tags.NotSubmitted],
    ['WalletError', WalletError, new WalletError.Closed(), WalletError_Tags.Closed],
  ])('construct %s and tell it from other errors', (_name, type, error, tag) => {
    expect(error).toBeInstanceOf(Error);
    expect(error.tag).toBe(tag);
    expect(type.instanceOf(error)).toBe(true);
    expect(type.instanceOf(new Error('plain'))).toBe(false);
  });

  it('tell one Paykit error type from another', () => {
    expect(WalletError.instanceOf(new StorageError.Unknown())).toBe(false);
    expect(StorageError.instanceOf(new WalletError.Closed())).toBe(false);
  });
});
