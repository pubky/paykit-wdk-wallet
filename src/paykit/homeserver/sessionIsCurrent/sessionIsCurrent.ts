// TEMPORARY. react-native-pubky 0.16.0 cannot look up an identity's homeserver
// past its own cache, so this folder asks the pkarr relays itself. Delete the
// folder when the binding exists:
// https://github.com/pubky/pubky-core-ffi/issues/84
import { HomeserverError } from '@synonymdev/react-native-paykit';
import { resolve } from '@synonymdev/react-native-pubky';
import { hexToBytes } from '@noble/hashes/utils';

import { MAX_PAYLOAD_BYTES, readPkarrPacket, type PkarrPacket } from './pkarrPacket';

/** The default relays of pkarr 9.0.0, which the Pubky client uses too. */
const RELAYS = ['https://pkarr.pubky.app', 'https://pkarr.pubky.org'];

/** Paykit stops waiting after 10 seconds. */
const TIMEOUT_MS = 8_000;

const PUBLIC_KEY_BYTES = 32;

/**
 * Whether `pubky` names `homeserver` as its own now. `false` means that its
 * newest signed packet names another homeserver or none. Throws a
 * `HomeserverError` when no relay gives a valid packet.
 */
export async function sessionIsCurrent(pubky: string, homeserver: string): Promise<boolean> {
  // The client's packet can come from its cache, so it never decides alone. It
  // helps when this device has seen a move that the relays have not.
  const fromClient = withTimeout(() => askPubkyClient(pubky)).catch(() => undefined);
  const answers = await Promise.allSettled(
    RELAYS.map((relay) => withTimeout((signal) => askRelay(relay, pubky, signal))),
  );

  const packets = answers.flatMap((answer) => (answer.status === 'fulfilled' ? [answer.value] : []));
  if (packets.length === 0) {
    const timedOut = answers.some(
      (answer) => answer.status === 'rejected' && HomeserverError.Timeout.instanceOf(answer.reason),
    );
    throw timedOut ? new HomeserverError.Timeout() : new HomeserverError.Unavailable();
  }

  const clientPacket = await fromClient;
  if (clientPacket) packets.push(clientPacket);
  const newest = packets.reduce((a, b) => (b.timestamp > a.timestamp ? b : a));
  return newest.homeserver === homeserver;
}

async function askRelay(relay: string, pubky: string, signal: AbortSignal): Promise<PkarrPacket> {
  // Without NetworkOnly a relay may answer from its own cache.
  const response = await fetch(`${relay}/${pubky}?policy=NetworkOnly`, {
    headers: { 'cache-control': 'no-cache, no-store, must-revalidate' },
    signal,
  });
  if (!response.ok) throw new Error(`A pkarr relay answered ${response.status}`);
  return readPkarrPacket(pubky, await readPayload(response));
}

async function askPubkyClient(pubky: string): Promise<PkarrPacket> {
  const result = await resolve(pubky);
  if ('error' in result) throw result.error;
  const signedPacket = hexToBytes(result.value.signed_packet);
  return readPkarrPacket(pubky, signedPacket.subarray(PUBLIC_KEY_BYTES));
}

/** Reads the body, and stops the download once it is too long for a packet. */
async function readPayload(response: Response): Promise<Uint8Array> {
  // Expo's fetch streams the body. React Native's own fetch has no `body`.
  const reader = response.body?.getReader();
  if (!reader) throw new Error('A pkarr relay sent no body');

  const payload = new Uint8Array(MAX_PAYLOAD_BYTES);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return payload.subarray(0, length);
    if (length + value.length > MAX_PAYLOAD_BYTES) {
      await reader.cancel();
      throw new Error('A pkarr relay sent too much');
    }
    payload.set(value, length);
    length += value.length;
  }
}

/** Ends with a `Timeout` after TIMEOUT_MS, even if `lookup` ignores the signal. */
async function withTimeout<T>(lookup: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new HomeserverError.Timeout());
      controller.abort();
    }, TIMEOUT_MS);
  });
  try {
    return await Promise.race([lookup(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
