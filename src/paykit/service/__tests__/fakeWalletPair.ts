// Two phones whose fake wallets hand lists, requests and proofs to each other.
//
// Everything of ours is real: People, its tables, the payment journal and the
// host loop, on one SQLite file for each phone. Paykit is not. Its package has
// libraries for iOS and Android only, so it cannot run in Jest. The wallets
// here follow a script of its protocol, so these tests prove OUR code against
// that script, and nothing about Paykit. Only two devices can prove that.
import { join } from 'node:path';

import {
  FeedWake,
  ListCall_Tags,
  MessageDelivery,
  OneTimeRequestStatus,
  PayeeStatus,
  PaymentOutcome,
  PaymentStage,
  RequestDestination_Tags,
  StoppedBy,
  WalletError,
  WalletEventData,
  type Amount,
  type NativeWalletInterface,
  type OneTimeRequest,
  type PaymentEntry,
  type PaymentOptions,
  type PrivateListEndpoint,
  type ShownDestination,
} from '@synonymdev/react-native-paykit';

import { identityToPubky } from '../../homeserver/z32';
import { AttemptJournal } from '../../method/attemptJournal';
import { openNodeDatabase, type NodeDatabase } from '../../store/__tests__/nodeDatabase';
import { toHex } from '../bytes';
import { CreditRecords } from '../creditRecords';
import { HostLoop } from '../hostLoop';
import { People } from '../people';
import { bytes32, failure, FakeWallet, payeeRequest, paymentResult, receivedRequest, report } from './fakeWallet';

type Endpoint = { identifier: string; payload: string };

/** What both phones share: the payments on the chain. */
export type Chain = { transactions: { to: string; amount: Amount }[]; confirms: boolean };

/** One phone. Its wallet stands for what Paykit keeps, so it outlives a restart. */
export class Phone {
  readonly wallet = new FakeWallet();
  readonly pubky: string;
  readonly usdtAddress: string;
  people!: People;
  private peer!: Phone;
  private database: NodeDatabase | undefined;
  private journal!: AttemptJournal;
  private loop: HostLoop | undefined;
  /** What the peer has not taken yet. */
  private outbox: { msgId?: string; arrive: () => void }[] = [];
  /** The peer's last Private Payment List. */
  private peerList: PrivateListEndpoint[] = [];
  /** Where each request of the peer wants its money, by request hash. */
  private readonly peerEndpoints = new Map<string, Endpoint[]>();
  private lastSequence = 1n;

  /** Runs when a transaction is out and Paykit has not heard so. */
  afterBroadcast: () => Promise<void> = async () => {};

  constructor(
    private readonly identity: ArrayBuffer,
    private readonly folder: string,
    private readonly chain: Chain,
  ) {
    this.pubky = identityToPubky(identity);
    this.usdtAddress = `0x${this.pubky}`;
    this.scriptWallet();
  }

  connect(peer: Phone): void {
    this.peer = peer;
  }

  /** The app starts, or ends like a killed one and starts again. Calls that were under way never end well. */
  restart(): void {
    this.loop?.stop();
    this.database?.close();
    const database = openNodeDatabase(join(this.folder, `${this.pubky}.db`));
    this.database = database;
    this.journal = new AttemptJournal(database);
    this.people = new People(this.wallet as unknown as NativeWalletInterface, {
      database,
      ownPubky: this.pubky,
      addresses: { issue: async () => `bitcoin-${newNumber()}` },
      journal: this.journal,
      ownUsdtAddress: async () => this.usdtAddress,
      randomBytes: (length) => new Uint8Array(length).fill(newNumber()),
      restoredAtMs: undefined,
      resumeSoon: () => this.loop?.resumeSoon(),
      backUpSoon: () => {},
    });
    this.loop = new HostLoop(this.wallet, this.people.duties, () => {}, () => {});
    this.loop.start();
  }

  close(): void {
    this.loop?.stop();
    this.database?.close();
  }

  credits() {
    return new CreditRecords(this.database!).all();
  }

  /** Adds to what FakeWallet does: the other side hears of it. */
  private scriptWallet(): void {
    const { wallet } = this;

    const queueLists = wallet.queueLists.getMockImplementation()!;
    wallet.queueLists.mockImplementation(async (calls) => {
      const answers = await queueLists(calls);
      calls.forEach((call, index) => {
        const endpoints = call.tag === ListCall_Tags.Publish ? call.inner.endpoints : [];
        this.send(() => (this.peer.peerList = endpoints), answers[index]?.msgId);
      });
      return answers;
    });

    const sendRequest = wallet.sendRequest.getMockImplementation()!;
    wallet.sendRequest.mockImplementation(async (payer, draft) => {
      const sent = await sendRequest(payer, draft);
      const { amount, destination, metadataJson } = draft;
      const id = { payee: this.identity, requestHash: sent.request!.requestHash };
      if (destination?.tag !== RequestDestination_Tags.Endpoints) throw new Error('A request names its endpoints here');
      const { endpoints } = destination.inner;
      const request = receivedRequest({ id, amount, metadataJson, createdAtMs: BigInt(Date.now()) });
      this.send(() => {
        this.peer.peerEndpoints.set(toHex(id.requestHash), endpoints);
        this.peer.wallet.received.push(request);
      }, sent.msgId);
      return sent;
    });

    const cancelSentRequest = wallet.cancelSentRequest.getMockImplementation()!;
    wallet.cancelSentRequest.mockImplementation(async (record, reason) => {
      const msgId = await cancelSentRequest(record, reason);
      const { requestHash } = wallet.activity.find((entry) => entry.record === record)!;
      this.send(() => {
        const request = this.peer.findReceived(requestHash!);
        if (request.status !== OneTimeRequestStatus.Open) return;
        Object.assign(request, { status: OneTimeRequestStatus.Cancelled, stoppedBy: StoppedBy.Payee });
      }, msgId);
      return msgId;
    });

    const rejectRequest = wallet.rejectRequest.getMockImplementation()!;
    wallet.rejectRequest.mockImplementation(async (id, reason) => {
      const msgId = await rejectRequest(id, reason);
      this.send(() => {
        const entry = this.peer.findSent(id.requestHash);
        Object.assign(entry, { status: PayeeStatus.Rejected, stoppedBy: StoppedBy.Payer });
      }, msgId);
      return msgId;
    });

    const confirmPayment = wallet.confirmPayment.getMockImplementation()!;
    wallet.confirmPayment.mockImplementation(async (record, details) =>
      this.chain.confirms ? confirmPayment(record, details) : undefined,
    );

    wallet.requestDestinationPreview.mockImplementation(async ({ requestHash }) => {
      const { amount } = this.findReceived(requestHash);
      return this.peerEndpoints.get(toHex(requestHash))!.map((endpoint) => shown(endpoint, amount));
    });
    wallet.contactDestinationPreview.mockImplementation(async (_payee, amount) => {
      if (this.peerList.length === 0) throw new WalletError.NeedsUser(failure('no_private_lists'));
      return this.peerList.map((endpoint) => shown(endpoint, amount));
    });

    wallet.payRequest.mockImplementation(async ({ requestHash }, options) => {
      const request = this.findReceived(requestHash);
      if (request.status !== OneTimeRequestStatus.Open) throw new WalletError.Permanent(failure('already_paid'));
      request.status = OneTimeRequestStatus.BeingPaidHere;
      const [destination] = await wallet.requestDestinationPreview(request.id, options);
      return this.pay(destination!, options, request);
    });
    wallet.payWithoutRequest.mockImplementation(async (payee, amount, options) => {
      const [destination] = await wallet.contactDestinationPreview(payee, amount, options);
      return this.pay(destination!, options);
    });
    wallet.resumePayments.mockImplementation(async () => {
      wallet.calls.push('resumePayments');
      wallet.entries.filter(({ stage }) => stage === PaymentStage.Paying).forEach((entry) => this.settle(entry));
      return [];
    });

    const feedWait = wallet.feedWait.getMockImplementation()!;
    wallet.feedWait.mockImplementation(async (...args) =>
      // What came in while the loop was busy.
      wallet.reads.length > 0 ? FeedWake.Ready : feedWait(...args),
    );

    wallet.flush.mockImplementation(async () => {
      wallet.calls.push('flush');
      this.deliver();
    });
  }

  /** Does what Paykit and our payment method do together for one payment. */
  private async pay({ identifier, payload, amount }: ShownDestination, options: PaymentOptions, request?: OneTimeRequest) {
    if (options.endpoint !== identifier || options.expectedAmount?.value !== amount.value) throw new Error('Not as shown');
    const attemptId = `attempt-${newNumber()}`;
    const entry = {
      attemptId,
      payee: this.peer.identity,
      requestHash: request?.id.requestHash,
      amount,
      stage: PaymentStage.Paying,
      paidByMethod: false,
    } as PaymentEntry;
    this.wallet.entries.push(entry);
    this.journal.start({
      attemptId,
      endpoint: identifier,
      payer: this.pubky,
      payee: this.peer.pubky,
      address: payload,
      amount: 1n,
    });
    this.journal.saveSigned(attemptId, { id: attemptId, raw: 'raw' });
    this.chain.transactions.push({ to: payload, amount });
    await this.afterBroadcast();
    this.settle(entry);
    return paymentResult(new PaymentOutcome.Paid({ attemptId, proofMessageId: undefined }));
  }

  /** The chain shows the payment: Paykit records it, and sends the proof. */
  private settle(entry: PaymentEntry): void {
    const { attemptId, amount, requestHash } = entry;
    this.journal.markPaid(attemptId, {}, Date.now());
    Object.assign(entry, { stage: PaymentStage.Finished, paidByMethod: true });
    this.wallet.outcomes.push(new PaymentOutcome.Paid({ attemptId, proofMessageId: undefined }));
    if (requestHash) this.findReceived(requestHash).status = OneTimeRequestStatus.Paid;
    this.send(() => {
      const proof = { status: PayeeStatus.ProofReceived, attemptId };
      if (requestHash) Object.assign(this.peer.findSent(requestHash), proof);
      else this.peer.wallet.activity.push(payeeRequest({ record: newBytes(), payer: this.identity, amount, ...proof }));
    });
  }

  private send(arrive: () => void, msgId?: string): void {
    this.outbox.push({ msgId, arrive });
    this.deliver();
  }

  /** A wallet takes messages only from people that its user has added. */
  private deliver(): void {
    const { peer } = this;
    if (this.outbox.length === 0 || !peer.wallet.kept.has(toHex(this.identity))) return;
    for (const { msgId, arrive } of this.outbox) {
      arrive();
      if (msgId) this.wallet.deliveries.set(msgId, new MessageDelivery.Accepted({ acceptedAtMs: 1n }));
    }
    this.outbox = [];
    peer.hearNews();
  }

  private hearNews(): void {
    this.lastSequence += 1n;
    this.wallet.reads.push(report({ sequence: this.lastSequence }));
    this.wallet.events.push({ id: newBytes(), owners: ['paykit'], data: new WalletEventData.Other() });
    this.wallet.wake(FeedWake.Ready);
  }

  private findReceived(requestHash: ArrayBuffer): OneTimeRequest {
    return this.wallet.received.find(({ id }) => toHex(id.requestHash) === toHex(requestHash))!;
  }

  private findSent(requestHash: ArrayBuffer) {
    return this.wallet.activity.find((entry) => entry.requestHash && toHex(entry.requestHash) === toHex(requestHash))!;
  }
}

/** Ana and Ben, both started. Neither has added the other. */
export function startTwoPhones(folder: string): { ana: Phone; ben: Phone; chain: Chain } {
  const chain: Chain = { transactions: [], confirms: true };
  const ana = new Phone(bytes32(0xa1), folder, chain);
  const ben = new Phone(bytes32(0xb2), folder, chain);
  ana.connect(ben);
  ben.connect(ana);
  ana.restart();
  ben.restart();
  return { ana, ben, chain };
}

function shown({ identifier, payload }: Endpoint, amount: Amount): ShownDestination {
  return { appId: bytes32(1), identifier, payload, payloadHash: bytes32(2), amount, confirmations: [] };
}

/** Far from the numbers that FakeWallet gives out. */
let lastNumber = 1_000;
const newNumber = () => (lastNumber += 1);
const newBytes = () => bytes32(newNumber());
