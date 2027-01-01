// What Paykit expects of any WalletStore (paykit-ffi/src/store.rs). It
// imports only Paykit, so another app can run it on its own store.
import { StoreWrite, type WalletStore } from '@synonymdev/react-native-paykit';

export type StoreUnderTest = {
  store: WalletStore;
  /** Close the store and open its data again, as after an app restart. */
  reopen: () => WalletStore;
  cleanUp: () => void;
};

const NAMESPACE = 'wallet';

export const bytes = (...values: number[]): ArrayBuffer => new Uint8Array(values).buffer;
export const list = (buffer: ArrayBuffer | undefined) => buffer && Array.from(new Uint8Array(buffer));

export const put = (key: number[], value: number[] = [1]) =>
  new StoreWrite.Put({ key: bytes(...key), value: bytes(...value) });
const remove = (...key: number[]) => new StoreWrite.Delete({ key: bytes(...key) });
const removePrefix = (...prefix: number[]) => new StoreWrite.DeletePrefix({ prefix: bytes(...prefix) });

export const keysOf = (
  store: WalletStore,
  prefix: number[] = [],
  { after, limit = 100, namespace = NAMESPACE }: { after?: number[]; limit?: number; namespace?: string } = {},
) => store.scan(namespace, bytes(...prefix), after && bytes(...after), limit).map((entry) => list(entry.key));

export function describeWalletStoreContract(makeStore: () => StoreUnderTest): void {
  describe('WalletStore contract', () => {
    const owner = bytes(7, 7);
    let current: StoreUnderTest;
    let store: WalletStore;

    beforeEach(() => {
      current = makeStore();
      store = current.store;
      store.acquire(NAMESPACE, owner);
    });
    afterEach(() => current.cleanUp());

    const commit = (...writes: StoreWrite[]) => store.commitIf(NAMESPACE, owner, writes);

    describe('get', () => {
      it('returns the value of the exact key in the namespace', () => {
        commit(put([1, 2], [3, 0, 255]));
        expect(list(store.get(NAMESPACE, bytes(1, 2)))).toEqual([3, 0, 255]);
        expect(store.get(NAMESPACE, bytes(1))).toBeUndefined();
        expect(store.get('other', bytes(1, 2))).toBeUndefined();
      });

      it('tells an empty value from an absent one', () => {
        commit(put([1], []));
        expect(list(store.get(NAMESPACE, bytes(1)))).toEqual([]);
      });

      it('accepts an empty key', () => {
        commit(put([], [5]));
        expect(list(store.get(NAMESPACE, bytes()))).toEqual([5]);
        commit(remove());
        expect(store.get(NAMESPACE, bytes())).toBeUndefined();
      });

      it('shares no memory with the caller', () => {
        const value = bytes(1, 2);
        commit(new StoreWrite.Put({ key: bytes(1), value }));
        new Uint8Array(value).fill(9);
        const read = store.get(NAMESPACE, bytes(1))!;
        expect(list(read)).toEqual([1, 2]);
        new Uint8Array(read).fill(9);
        expect(list(store.get(NAMESPACE, bytes(1)))).toEqual([1, 2]);
      });
    });

    describe('scan', () => {
      it('orders keys by unsigned bytes, a shorter key first', () => {
        commit(put([0xff]), put([0x80]), put([0x7f]), put([1, 0]), put([1]), put([0]));
        expect(keysOf(store)).toEqual([[0], [1], [1, 0], [0x7f], [0x80], [0xff]]);
      });

      it('returns keys with their values', () => {
        commit(put([1, 1], [5]), put([1, 2], [6]));
        const entries = store.scan(NAMESPACE, bytes(1), undefined, 10);
        expect(entries.map(({ key, value }) => [list(key), list(value)])).toEqual([
          [[1, 1], [5]],
          [[1, 2], [6]],
        ]);
      });

      it('returns only keys that start with the prefix', () => {
        commit(put([1]), put([1, 0xff]), put([1, 0xff, 0]), put([1, 0xff, 0xff]), put([2]), put([0xff]), put([0xff, 0xff, 1]));
        expect(keysOf(store, [1])).toEqual([[1], [1, 0xff], [1, 0xff, 0], [1, 0xff, 0xff]]);
        expect(keysOf(store, [1, 0xff])).toEqual([[1, 0xff], [1, 0xff, 0], [1, 0xff, 0xff]]);
        expect(keysOf(store, [0xff])).toEqual([[0xff], [0xff, 0xff, 1]]);
        expect(keysOf(store, [0xff, 0xff])).toEqual([[0xff, 0xff, 1]]);
      });

      it('starts past `after`, wherever it lies', () => {
        commit(put([1]), put([2, 1]), put([2, 2]), put([2, 3]), put([3]));
        expect(keysOf(store, [2], { after: [2, 1] })).toEqual([[2, 2], [2, 3]]);
        expect(keysOf(store, [2], { after: [2, 1, 0] })).toEqual([[2, 2], [2, 3]]);
        expect(keysOf(store, [2], { after: [1] })).toEqual([[2, 1], [2, 2], [2, 3]]);
        expect(keysOf(store, [2], { after: [2, 3] })).toEqual([]);
        expect(keysOf(store, [2], { after: [3] })).toEqual([]);
        expect(keysOf(store, [], { after: [2, 3] })).toEqual([[3]]);
      });

      it('excludes `after` when it equals the prefix', () => {
        commit(put([2]), put([2, 1]));
        expect(keysOf(store, [2], { after: [2] })).toEqual([[2, 1]]);
      });

      it('returns at most `limit` keys', () => {
        commit(put([1]), put([2]), put([3]));
        expect(keysOf(store, [], { limit: 2 })).toEqual([[1], [2]]);
        expect(keysOf(store, [], { limit: 2, after: [2] })).toEqual([[3]]);
        expect(keysOf(store, [], { limit: 0 })).toEqual([]);
      });
    });

    describe('commitIf', () => {
      it('applies writes in order', () => {
        commit(put([1], [1]), put([1], [2]), put([2]), remove(2), removePrefix(3), put([3]));
        expect(keysOf(store)).toEqual([[1], [3]]);
        expect(list(store.get(NAMESPACE, bytes(1)))).toEqual([2]);
      });

      it('ignores a delete of an absent key, and accepts no writes', () => {
        expect(commit(remove(1), removePrefix(1))).toBe(true);
        expect(commit()).toBe(true);
      });

      it('deletes a prefix without touching its neighbours', () => {
        commit(put([0]), put([1]), put([1, 0xff]), put([2]), put([0xff]), put([0xff, 0xff]));
        commit(removePrefix(1));
        expect(keysOf(store)).toEqual([[0], [2], [0xff], [0xff, 0xff]]);
        commit(removePrefix(0xff, 0xff));
        expect(keysOf(store)).toEqual([[0], [2], [0xff]]);
        commit(removePrefix(0xff));
        expect(keysOf(store)).toEqual([[0], [2]]);
      });

      it('deletes the whole namespace, and only it, for an empty prefix', () => {
        store.acquire('other', owner);
        store.commitIf('other', owner, [put([1])]);
        commit(put([0]), put([0xff]));
        commit(removePrefix());
        expect(keysOf(store)).toEqual([]);
        expect(keysOf(store, [], { namespace: 'other' })).toEqual([[1]]);
      });

      it('applies nothing for anyone but the owner', () => {
        expect(store.commitIf(NAMESPACE, bytes(8), [put([1])])).toBe(false);
        expect(store.commitIf('other', owner, [put([1])])).toBe(false);
        store.release(NAMESPACE, owner);
        expect(commit(put([1]))).toBe(false);
        expect(keysOf(store)).toEqual([]);
      });
    });

    describe('owners', () => {
      it('refuses a namespace that is owned, also to its owner', () => {
        expect(store.acquire(NAMESPACE, bytes(8))).toBe(false);
        expect(store.acquire(NAMESPACE, owner)).toBe(false);
        expect(store.acquire('other', bytes(8))).toBe(true);
      });

      it('releases more than once, and never frees another owner', () => {
        store.release(NAMESPACE, bytes(8));
        expect(store.acquire(NAMESPACE, bytes(8))).toBe(false);

        store.release(NAMESPACE, owner);
        store.release(NAMESPACE, owner);
        expect(store.acquire(NAMESPACE, bytes(8))).toBe(true);
        store.release(NAMESPACE, owner);
        expect(store.acquire(NAMESPACE, bytes(9))).toBe(false);
      });
    });

    it('keeps committed data, and frees every namespace, after a restart', () => {
      commit(put([1], [4]), put([2]));
      const reopened = current.reopen();
      expect(keysOf(reopened)).toEqual([[1], [2]]);
      expect(list(reopened.get(NAMESPACE, bytes(1)))).toEqual([4]);
      expect(reopened.acquire(NAMESPACE, bytes(8))).toBe(true);
    });
  });
}
