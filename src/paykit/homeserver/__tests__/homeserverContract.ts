// What Paykit expects of any WalletHomeserver (paykit-ffi/src/environment.rs).
// Run it against your own by passing a function that makes an empty one.
import { HomeserverError_Tags, type WalletHomeserver } from '@synonymdev/react-native-paykit';

type Homeserver = {
  homeserver: WalletHomeserver;
  /** An identity with a session. */
  identity: ArrayBuffer;
  /** Another identity, without a session. */
  stranger: ArrayBuffer;
};

const LIMIT_MS = 10_000n;

const bytes = (...values: number[]) => new Uint8Array(values).buffer;

export function describeWalletHomeserverContract(name: string, make: () => Homeserver | Promise<Homeserver>) {
  describe(`${name} keeps the WalletHomeserver contract`, () => {
    let homeserver: WalletHomeserver;
    let identity: ArrayBuffer;
    let stranger: ArrayBuffer;

    beforeEach(async () => {
      ({ homeserver, identity, stranger } = await make());
    });

    const read = async (path: string) => {
      const file = await homeserver.get(identity, path, LIMIT_MS);
      return file && [...new Uint8Array(file)];
    };

    it.each(['/pub/app/file', '/priv/app/file'])('writes, replaces and removes %s', async (path) => {
      expect(await read(path)).toBeUndefined();

      await homeserver.put(identity, path, bytes(0, 255, 7));
      expect(await read(path)).toEqual([0, 255, 7]);

      await homeserver.put(identity, path, bytes());
      expect(await read(path)).toEqual([]);

      await homeserver.delete_(identity, path);
      expect(await read(path)).toBeUndefined();
    });

    it('succeeds in deleting a file that is not there', async () => {
      await expect(homeserver.delete_(identity, '/priv/app/none')).resolves.toBeUndefined();
    });

    it('lists the names of all files directly in a folder', async () => {
      for (const file of ['a', 'b', 'c', 'd', 'e', 'nested/f']) {
        await homeserver.put(identity, `/priv/app/${file}`, bytes(1));
      }
      await homeserver.put(identity, '/priv/other/g', bytes(1));

      expect((await homeserver.list(identity, '/priv/app/')).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    });

    it('lists nothing for a folder that is not there', async () => {
      expect(await homeserver.list(identity, '/priv/app/')).toEqual([]);
    });

    it('answers Unavailable without a session', async () => {
      const unavailable = { tag: HomeserverError_Tags.Unavailable };
      await expect(homeserver.get(stranger, '/priv/app/file', LIMIT_MS)).rejects.toMatchObject(unavailable);
      await expect(homeserver.list(stranger, '/priv/app/')).rejects.toMatchObject(unavailable);
      await expect(homeserver.put(stranger, '/priv/app/file', bytes(1))).rejects.toMatchObject(unavailable);
      await expect(homeserver.delete_(stranger, '/priv/app/file')).rejects.toMatchObject(unavailable);
      await expect(homeserver.sessionIsCurrent(stranger)).rejects.toMatchObject(unavailable);
    });
  });
}
