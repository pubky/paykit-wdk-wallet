// Builds and signs pkarr packets for the tests.
import { ed25519 } from '@noble/curves/ed25519';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';

import { identityToPubky } from '../../z32';

export const SVCB = 64;
export const HTTPS = 65;
export const TXT = 16;

export function createIdentity(seed: number) {
  const secretKey = new Uint8Array(32).fill(seed);
  const publicKey = ed25519.getPublicKey(secretKey);
  return { secretKey, publicKey, pubky: identityToPubky(publicKey.slice().buffer) };
}

export type Identity = ReturnType<typeof createIdentity>;

const uint16 = (value: number) => Uint8Array.of(value >> 8, value & 0xff);

export function dnsName(name: string): Uint8Array {
  const labels = name.split('.').map((label) => concatBytes(Uint8Array.of(label.length), utf8ToBytes(label)));
  return concatBytes(...labels, Uint8Array.of(0));
}

export function dnsRecord(name: Uint8Array, type: number, data: Uint8Array): Uint8Array {
  const classAndTimeToLive = Uint8Array.of(0, 1, 0, 0, 14, 16);
  return concatBytes(name, uint16(type), classAndTimeToLive, uint16(data.length), data);
}

/** An SVCB or HTTPS record: priority 0, then the target. */
export function serviceRecord(name: Uint8Array, target: Uint8Array, type = HTTPS): Uint8Array {
  return dnsRecord(name, type, concatBytes(uint16(0), target));
}

/** The first record starts at byte 12. */
export function dnsPacket(...records: Uint8Array[]): Uint8Array {
  return concatBytes(Uint8Array.of(0, 0, 0x80, 0, 0, 0), uint16(records.length), new Uint8Array(4), ...records);
}

/** The payload a relay sends: signature, timestamp, DNS packet. */
export function sign(identity: Identity, packet: Uint8Array, timestamp = 1n): Uint8Array {
  const signed = concatBytes(utf8ToBytes(`3:seqi${timestamp}e1:v${packet.length}:`), packet);
  const timestampBytes = new Uint8Array(8);
  new DataView(timestampBytes.buffer).setBigUint64(0, timestamp);
  return concatBytes(ed25519.sign(signed, identity.secretKey), timestampBytes, packet);
}

/** A packet whose `_pubky` record names `homeserver`. */
export function packetNaming(identity: Identity, homeserver: string, timestamp?: bigint): Uint8Array {
  const record = serviceRecord(dnsName(`_pubky.${identity.pubky}`), dnsName(homeserver));
  return sign(identity, dnsPacket(record), timestamp);
}
