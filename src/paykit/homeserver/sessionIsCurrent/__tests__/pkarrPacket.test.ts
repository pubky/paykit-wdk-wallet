import { concatBytes, hexToBytes } from '@noble/hashes/utils';

import { MAX_PAYLOAD_BYTES, readPkarrPacket } from '../pkarrPacket';
import {
  createIdentity,
  dnsName,
  dnsPacket,
  dnsRecord,
  HTTPS,
  packetNaming,
  serviceRecord,
  sign,
  SVCB,
  TXT,
} from './signedPacket';

const user = createIdentity(7);
const homeserver = createIdentity(9).pubky;
const pubkyName = dnsName(`_pubky.${user.pubky}`);

/** A compression pointer to `offset` in the DNS packet. */
const pointer = (offset: number) => Uint8Array.of(0xc0 | (offset >> 8), offset & 0xff);

const read = (...records: Uint8Array[]) => readPkarrPacket(user.pubky, sign(user, dnsPacket(...records)));

it('reads a packet made by pkarr 9.0.0', () => {
  // Keys from the seeds 7 and 9, a `_dnslink` TXT record, then `_pubky` as HTTPS.
  const payload = hexToBytes(
    '3728f9670a998509c9a007c152c0e20756f96e7df23e96f785bdf0a247dce44866eca3e2bccb98b123fb66da2b85ade0' +
      '49422944b59a801d771986483962270e0006474846204000000080000000000200000000085f646e736c696e6b34376a' +
      '66676161396e75746a7969787a696b623774676d736639676b77713769717a3439387a72316e6435696731666e673465' +
      '7379000010000100000e10001615646e736c696e6b3d2f697066732f6578616d706c65065f7075626b79c01500410001' +
      '00000e10003800003439776d3165716e34776464697333383578646773796d3762356765393534397a70636a686d6473' +
      '7a796d69636f70786a3661637900',
  );
  expect(readPkarrPacket(user.pubky, payload)).toEqual({ timestamp: 1_767_225_600_000_000n, homeserver });
});

it('reads an SVCB record', () => {
  expect(read(serviceRecord(pubkyName, dnsName(homeserver), SVCB)).homeserver).toBe(homeserver);
});

it('takes the first record with the right name and type', () => {
  const packet = read(
    serviceRecord(dnsName(user.pubky), dnsName('apex')),
    dnsRecord(pubkyName, TXT, Uint8Array.of(0)),
    serviceRecord(pubkyName, dnsName(homeserver)),
    serviceRecord(pubkyName, dnsName('second')),
  );
  expect(packet.homeserver).toBe(homeserver);
});

it('skips questions', () => {
  const packet = dnsPacket(
    concatBytes(pubkyName, Uint8Array.of(0, HTTPS, 0, 1)),
    serviceRecord(pointer(12), dnsName(homeserver)),
  );
  packet.set([0, 1, 0, 1], 4); // one question, one answer
  expect(readPkarrPacket(user.pubky, sign(user, packet)).homeserver).toBe(homeserver);
});

it('finds no homeserver without a _pubky record', () => {
  expect(read(dnsRecord(dnsName(`_dnslink.${user.pubky}`), TXT, Uint8Array.of(0))).homeserver).toBeUndefined();
  expect(read().homeserver).toBeUndefined();
});

it('refuses a packet that was changed', () => {
  const payload = packetNaming(user, homeserver);
  for (const index of [0, 71, payload.length - 2]) {
    const changed = payload.slice();
    changed[index] ^= 1;
    expect(() => readPkarrPacket(user.pubky, changed)).toThrow('signature');
  }
});

it('refuses a packet that another key signed', () => {
  expect(() => readPkarrPacket(user.pubky, packetNaming(createIdentity(8), homeserver))).toThrow('signature');
});

it('refuses a payload of the wrong size', () => {
  expect(() => readPkarrPacket(user.pubky, new Uint8Array(71))).toThrow('size');
  expect(() => readPkarrPacket(user.pubky, new Uint8Array(MAX_PAYLOAD_BYTES + 1))).toThrow('size');
});

it('refuses a DNS packet that is cut off anywhere', () => {
  const packet = dnsPacket(serviceRecord(pubkyName, dnsName(homeserver)));
  for (let length = 0; length < packet.length; length++) {
    expect(() => readPkarrPacket(user.pubky, sign(user, packet.slice(0, length)))).toThrow();
  }
});

it.each([
  ['itself', pointer(12)],
  ['its own start', concatBytes(Uint8Array.of(1, 97), pointer(12))],
  ['a later place', pointer(20)],
])('refuses a name that points to %s', (_, name) => {
  expect(() => read(serviceRecord(name, dnsName(homeserver)))).toThrow('points forward');
});

it('refuses an unknown label type', () => {
  expect(() => read(serviceRecord(Uint8Array.of(0x40, 0), dnsName(homeserver)))).toThrow('label type');
});

it('refuses a target that is longer than its record', () => {
  const record = serviceRecord(pubkyName, dnsName(homeserver));
  const dataLengthAt = pubkyName.length + 8;
  record[dataLengthAt + 1] -= 1;
  expect(() => read(record)).toThrow('longer than its record');
});
