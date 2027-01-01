// Checks and reads a pkarr packet: the DNS records that an identity signs and
// publishes under its own key. Part of ./sessionIsCurrent.ts, so delete it
// together with that file.
import { ed25519 } from '@noble/curves/ed25519';
import { bytesToNumberBE } from '@noble/curves/utils';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import { utils } from '@scure/base';

const SIGNATURE_BYTES = 64;
/** The signature and the 8-byte timestamp come before the DNS packet. */
const HEADER_BYTES = SIGNATURE_BYTES + 8;
export const MAX_PAYLOAD_BYTES = HEADER_BYTES + 1000;

const DNS_HEADER_BYTES = 12;
const SVCB = 64;
const HTTPS = 65;

const z32 = utils.chain(
  utils.radix2(5),
  utils.alphabet('ybndrfg8ejkmcpqxot1uwisza345h769'),
  utils.join(''),
);

export type PkarrPacket = {
  /** When the identity signed it, in microseconds. The newest packet is the valid one. */
  timestamp: bigint;
  /** The homeserver that the `_pubky` record names, if there is such a record. */
  homeserver: string | undefined;
};

/**
 * Reads what a pkarr relay answers for `pubky`: signature, timestamp and DNS
 * packet. Throws if `pubky` did not sign it or if it is malformed.
 */
export function readPkarrPacket(pubky: string, payload: Uint8Array): PkarrPacket {
  if (payload.length < HEADER_BYTES || payload.length > MAX_PAYLOAD_BYTES) {
    throw new Error('A pkarr packet has the wrong size');
  }
  const signature = payload.subarray(0, SIGNATURE_BYTES);
  const timestamp = bytesToNumberBE(payload.subarray(SIGNATURE_BYTES, HEADER_BYTES));
  const dnsPacket = payload.subarray(HEADER_BYTES);

  // The signed form of a mutable item in the BitTorrent DHT (BEP 44).
  const signed = concatBytes(utf8ToBytes(`3:seqi${timestamp}e1:v${dnsPacket.length}:`), dnsPacket);
  // zip215: false asks for the strict check of RFC 8032.
  if (!ed25519.verify(signature, signed, z32.decode(pubky), { zip215: false })) {
    throw new Error('A pkarr packet has a bad signature');
  }
  return { timestamp, homeserver: findServiceTarget(dnsPacket, `_pubky.${pubky}`) };
}

/** The target of the first SVCB or HTTPS record called `name`. */
function findServiceTarget(dnsPacket: Uint8Array, name: string): string | undefined {
  // A DataView throws on every read past the end.
  const view = new DataView(dnsPacket.buffer, dnsPacket.byteOffset, dnsPacket.byteLength);
  const questionCount = view.getUint16(4);
  const answerCount = view.getUint16(6);

  let position = DNS_HEADER_BYTES;
  for (let i = 0; i < questionCount; i++) {
    position = readName(view, position).end + 4; // type and class
  }
  for (let i = 0; i < answerCount; i++) {
    const owner = readName(view, position);
    const type = view.getUint16(owner.end);
    // Class (2 bytes) and time to live (4) are of no use here.
    const dataLength = view.getUint16(owner.end + 8);
    const data = owner.end + 10;
    if (owner.name === name && (type === SVCB || type === HTTPS)) {
      const target = readName(view, data + 2); // after the priority
      if (target.end > data + dataLength) throw new Error('A DNS name is longer than its record');
      return target.name;
    }
    position = data + dataLength;
  }
  return undefined;
}

/** Reads the name at `start`. `end` is where the data after it begins. */
function readName(view: DataView, start: number): { name: string; end: number } {
  const labels: string[] = [];
  let position = start;
  let partStart = start;
  let end: number | undefined;
  for (;;) {
    const length = view.getUint8(position);
    if (length === 0) return { name: labels.join('.'), end: end ?? position + 1 };

    if (length >= 0xc0) {
      // A pointer: the name goes on at an earlier place. Each one must lead
      // further back than the last, so they cannot form a loop.
      const target = view.getUint16(position) & 0x3fff;
      if (target >= partStart) throw new Error('A DNS name points forward');
      end ??= position + 2;
      position = target;
      partStart = target;
    } else if (length < 0x40) {
      const characters = Array.from({ length }, (_, i) => view.getUint8(position + 1 + i));
      labels.push(String.fromCharCode(...characters));
      position += 1 + length;
    } else {
      throw new Error('A DNS name has an unknown label type');
    }
  }
}
