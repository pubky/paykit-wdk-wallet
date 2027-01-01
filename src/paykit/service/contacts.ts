// The user's contacts, and the Private Payment List that each one gets.
//
// The list holds only the USD₮ address. A Bitcoin payment does not show who
// made it, so without a request it could never be credited. Bitcoin is paid
// through Payment Requests only, each with an address of its own.
import { KeptPeer, ListCall, MessageDelivery_Tags, WalletError, type NativeWalletInterface } from '@synonymdev/react-native-paykit';

import { EVM_CHAIN } from '../../config/evmChain';
import { createSerialQueue } from '../../serialQueue';
import { z32 } from '../homeserver/z32';
import type { ContactRecord, ContactRecords } from './contactRecords';
import { codeOf, logPaykitError, withPaykitErrors } from './paykitErrors';
import type { AddContactResult, Contact } from './peopleTypes';

type ContactsWallet = Pick<
  NativeWalletInterface,
  'keptPeer' | 'keepPeer' | 'removePeers' | 'queueLists' | 'withdrawListFrom' | 'messageDelivery' | 'flush'
>;

export class Contacts {
  private readonly inTurn = createSerialQueue();
  /** Who got the list since the wallet was opened. Paykit renews it by itself, so once is enough. */
  private readonly shared = new Set<string>();

  constructor(
    private readonly wallet: ContactsWallet,
    private readonly records: ContactRecords,
    private readonly ownPubky: string,
    /** Give it a time limit: all work on contacts waits for it. */
    private readonly ownUsdtAddress: () => Promise<string>,
  ) {}

  /** By name. */
  all(): Contact[] {
    return this.records.all().map(({ pubky, name, linked }) => ({ pubky, name, state: linked ? 'linked' : 'linking' }));
  }

  /** Works offline: the contact is saved at once, and gets the list as soon as that is possible. */
  add(pubky: string, name: string): AddContactResult {
    if (!isPubky(pubky)) return 'not-a-pubky';
    if (pubky === this.ownPubky) return 'own-pubky';
    if (this.records.all().some((contact) => contact.pubky === pubky)) return 'already-a-contact';
    this.records.add(pubky, name);
    void this.sync().catch(logPaykitError);
    return 'added';
  }

  rename(pubky: string, name: string): void {
    this.records.rename(pubky, name);
  }

  /** When a step fails, this throws a PaykitError and the contact stays. The next sync then shares the list again. */
  remove(pubky: string): Promise<void> {
    return this.inTurn(() =>
      withPaykitErrors(async () => {
        const peer = identityOf(pubky);
        this.shared.delete(pubky);
        await this.withdrawList(peer);
        const [answer] = await this.wallet.removePeers([peer]);
        if (answer?.error) throw answer.error;
        this.records.remove(pubky);
        this.flush();
      }),
    );
  }

  /** Shares the list with each contact that still needs it, and looks up who is linked. Call it after each whole read. */
  sync(): Promise<void> {
    return this.inTurn(async () => {
      for (const contact of this.records.all()) {
        try {
          if (!contact.linked) await this.checkLink(contact);
          if (!this.shared.has(contact.pubky)) await this.shareList(contact);
        } catch (error) {
          if (!WalletError.instanceOf(error)) throw error;
          // The other contacts go on. The next sync tries this one again.
          logPaykitError(error);
        }
      }
    });
  }

  private async checkLink({ pubky, listMessageId }: ContactRecord): Promise<void> {
    if (!listMessageId) return;
    const delivery = await this.wallet.messageDelivery(listMessageId);
    if (delivery?.tag === MessageDelivery_Tags.Accepted) this.records.markLinked(pubky);
  }

  private async shareList({ pubky, listMessageId }: ContactRecord): Promise<void> {
    const peer = identityOf(pubky);
    const kept = await this.wallet.keptPeer(peer);
    // The user blocked them in another app. Paykit refuses the list until that ends.
    if (kept === KeptPeer.Blocked) return;
    if (kept !== KeptPeer.Kept) await this.wallet.keepPeer(peer);

    const endpoint = { identifier: EVM_CHAIN.endpointId, payload: await this.ownUsdtAddress(), singleUse: false };
    // Like publishListTo, but this also tells the ID of the message. The same list again sends nothing.
    const [answer] = await this.wallet.queueLists([new ListCall.Publish({ recipient: peer, endpoints: [endpoint] })]);
    if (answer?.error) throw answer.error;
    if (answer?.msgId && answer.msgId !== listMessageId) {
      this.records.saveListMessage(pubky, answer.msgId);
      this.flush();
    }
    this.shared.add(pubky);
  }

  private async withdrawList(peer: ArrayBuffer): Promise<void> {
    try {
      await this.wallet.withdrawListFrom(peer);
    } catch (error) {
      // An earlier withdrawal stands, and Paykit cannot tell whether it arrived. There is nothing more to do.
      if (codeOf(error) !== 'list_delivery_unknown') throw error;
    }
  }

  /** Sends what is queued. Not awaited: a contact that does not answer can hold it for a minute. */
  private flush(): void {
    void this.wallet.flush().catch(() => {});
  }
}

function identityOf(pubky: string): ArrayBuffer {
  return z32.decode(pubky).buffer as ArrayBuffer;
}

function isPubky(text: string): boolean {
  try {
    return z32.decode(text).length === 32;
  } catch {
    return false;
  }
}
