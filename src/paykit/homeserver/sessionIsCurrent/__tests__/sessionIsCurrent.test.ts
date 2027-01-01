import { HomeserverError_Tags } from '@synonymdev/react-native-paykit';
import { resolve } from '@synonymdev/react-native-pubky';
import { bytesToHex } from '@noble/hashes/utils';

import { sessionIsCurrent } from '../sessionIsCurrent';
import { createIdentity, dnsPacket, packetNaming, sign } from './signedPacket';

jest.mock('@synonymdev/react-native-pubky', () => ({ resolve: jest.fn() }));

const user = createIdentity(7);
const here = createIdentity(9).pubky;
const elsewhere = createIdentity(10).pubky;
const [OLD, NEW] = [1_000n, 2_000n];

const { Timeout, Unavailable } = HomeserverError_Tags;

type Answer = () => Promise<unknown>;

const status = (code: number, ...chunks: Uint8Array[]): Answer => async () => ({
  ok: code === 200,
  status: code,
  body: new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(chunk));
      controller.close();
    },
  }),
});
const sends = (payload: Uint8Array) => status(200, payload);
const unreachable: Answer = async () => {
  throw new TypeError('Network request failed');
};
const silent: Answer = () => new Promise(() => {});

const fetchMock = jest.fn();
const realFetch = globalThis.fetch;

function relaysAnswer(app: Answer, org: Answer) {
  fetchMock.mockImplementation((url: string) => (url.startsWith('https://pkarr.pubky.app/') ? app() : org()));
}

function clientAnswers(payload: Uint8Array) {
  const signedPacket = bytesToHex(user.publicKey) + bytesToHex(payload);
  jest.mocked(resolve).mockResolvedValue({ value: { signed_packet: signedPacket } } as never);
}

const check = () => sessionIsCurrent(user.pubky, here);

beforeEach(() => {
  globalThis.fetch = fetchMock;
  fetchMock.mockReset();
  jest.mocked(resolve).mockReset().mockResolvedValue({ error: new Error('not found') } as never);
});

afterEach(() => {
  globalThis.fetch = realFetch;
  jest.useRealTimers();
});

it('asks both relays past every cache', async () => {
  relaysAnswer(sends(packetNaming(user, here)), sends(packetNaming(user, here)));
  expect(await check()).toBe(true);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    `https://pkarr.pubky.app/${user.pubky}?policy=NetworkOnly`,
    `https://pkarr.pubky.org/${user.pubky}?policy=NetworkOnly`,
  ]);
  for (const [, init] of fetchMock.mock.calls) {
    expect(init.headers).toEqual({ 'cache-control': 'no-cache, no-store, must-revalidate' });
  }
});

it('answers no when the identity names another homeserver', async () => {
  relaysAnswer(sends(packetNaming(user, elsewhere)), sends(packetNaming(user, elsewhere)));
  expect(await check()).toBe(false);
});

it('answers no when the newest packet names no homeserver', async () => {
  relaysAnswer(sends(sign(user, dnsPacket(), NEW)), sends(packetNaming(user, here, OLD)));
  expect(await check()).toBe(false);
});

it('believes the relay with the newer packet', async () => {
  relaysAnswer(sends(packetNaming(user, here, OLD)), sends(packetNaming(user, elsewhere, NEW)));
  expect(await check()).toBe(false);
  relaysAnswer(sends(packetNaming(user, here, NEW)), sends(packetNaming(user, elsewhere, OLD)));
  expect(await check()).toBe(true);
});

it('joins a body that arrives in parts', async () => {
  const payload = packetNaming(user, here);
  relaysAnswer(status(200, payload.slice(0, 50), payload.slice(50)), unreachable);
  expect(await check()).toBe(true);
});

it.each<[string, Answer]>([
  ['is unreachable', unreachable],
  ['has no packet', status(404)],
  ['sends a forged packet', sends(packetNaming(createIdentity(8), elsewhere, NEW))],
  ['sends too much', sends(new Uint8Array(2_000))],
])('needs only one relay when the other %s', async (_, failure) => {
  relaysAnswer(failure, sends(packetNaming(user, here, OLD)));
  expect(await check()).toBe(true);
  relaysAnswer(sends(packetNaming(user, here, OLD)), failure);
  expect(await check()).toBe(true);
});

it.each<[string, Answer]>([
  ['are unreachable', unreachable],
  ['have no packet', status(404)],
  ['fail', status(500)],
  ['send forged packets', sends(packetNaming(createIdentity(8), here))],
])('fails when both relays %s, whatever the client knows', async (_, failure) => {
  clientAnswers(packetNaming(user, here));
  relaysAnswer(failure, failure);
  await expect(check()).rejects.toMatchObject({ tag: Unavailable });
});

it('times out when no relay answers in time', async () => {
  jest.useFakeTimers();
  relaysAnswer(silent, unreachable);
  const answer = expect(check()).rejects.toMatchObject({ tag: Timeout });
  await jest.advanceTimersByTimeAsync(8_000);
  await answer;
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
});

it('does not wait for the client longer than for a relay', async () => {
  jest.useFakeTimers();
  jest.mocked(resolve).mockReturnValue(new Promise(() => {}));
  relaysAnswer(sends(packetNaming(user, here)), unreachable);
  const answer = check();
  await jest.advanceTimersByTimeAsync(8_000);
  expect(await answer).toBe(true);
});

it('believes the client when its packet is newer', async () => {
  clientAnswers(packetNaming(user, elsewhere, NEW));
  relaysAnswer(sends(packetNaming(user, here, OLD)), sends(packetNaming(user, here, OLD)));
  expect(await check()).toBe(false);
});

it('ignores the client when its packet is older or forged', async () => {
  relaysAnswer(sends(packetNaming(user, here, NEW)), unreachable);
  clientAnswers(packetNaming(user, elsewhere, OLD));
  expect(await check()).toBe(true);
  clientAnswers(packetNaming(createIdentity(8), elsewhere, NEW + 1n));
  expect(await check()).toBe(true);
});
