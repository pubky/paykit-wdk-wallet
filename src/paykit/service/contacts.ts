// The user's contacts, and the Private Payment List that each one gets.
//
// The list holds only the USD₮ address. A Bitcoin payment does not show who
// made it, so without a request it could never be credited. Bitcoin is paid
// through Payment Requests only, each with an address of its own.
import { KeptPeer, ListCall, MessageDelivery_Tags, WalletError, type NativeWalletInterface } from '@synonymdev/react-native-paykit';

import { EVM_CHAIN } from '../../config/evmChain';
import { createSerialQueue } from '../../serialQueue';
import { pubkyToIdentity } from '../homeserver/z32';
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

  /** Works offline: this only saves the contact. The next sync shares the list. */
  add(pubky: string, name: string): AddContactResult {
    if (!isPubky(pubky)) return 'not-a-pubky';
    if (pubky === this.ownPubky) return 'own-pubky';
    if (this.records.all().some((contact) => contact.pubky === pubky)) return 'already-a-contact';
    this.records.add(pubky, name);
    return 'added';
  }

  rename(pubky: string, name: string): void {
    this.records.rename(pubky, name);
  }

  /** When a step fails, this throws a PaykitError and the contact stays. The next sync then shares the list again. */
  remove(pubky: string): Promise<void> {
    return this.inTurn(() =>
      withPaykitErrors(async () => {
        const peer = pubkyToIdentity(pubky);
        this.shared.delete(pubky);
        await this.withdrawList(peer);
        const [answer] = await this.wallet.removePeers([peer]);
        if (answer?.error) throw answer.error;
        this.records.remove(pubky);
        this.flush();
      }),
    );
  }

  /**
   * Shares the list with each contact that still needs it, and looks up who is
   * linked. Call it after each whole read. True if a contact is linked now.
   */
  sync(): Promise<boolean> {
    return this.inTurn(async () => {
      let hasNewLink = false;
      let usdtAddress: string | undefined;
      for (const contact of this.records.all()) {
        try {
          if (!contact.linked && (await this.hasAcceptedList(contact))) {
            this.records.markLinked(contact.pubky);
            hasNewLink = true;
          }
          if (this.shared.has(contact.pubky)) continue;
          usdtAddress ??= await this.ownUsdtAddress();
          await this.shareList(contact, usdtAddress);
        } catch (error) {
          if (!WalletError.instanceOf(error)) throw error;
          // The other contacts go on. The next sync tries this one again.
          logPaykitError(error);
        }
      }
      return hasNewLink;
    });
  }

  private async hasAcceptedList({ listMessageId }: ContactRecord): Promise<boolean> {
    if (!listMessageId) return false;
    const delivery = await this.wallet.messageDelivery(listMessageId);
    return delivery?.tag === MessageDelivery_Tags.Accepted;
  }

  private async shareList({ pubky, listMessageId }: ContactRecord, usdtAddress: string): Promise<void> {
    const peer = pubkyToIdentity(pubky);
    const kept = await this.wallet.keptPeer(peer);
    // The user blocked them in another app. Paykit refuses the list until that ends.
    if (kept === KeptPeer.Blocked) return;
    if (kept !== KeptPeer.Kept) await this.wallet.keepPeer(peer);

    const endpoint = { identifier: EVM_CHAIN.endpointId, payload: usdtAddress, singleUse: false };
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

function isPubky(text: string): boolean {
  try {
    return pubkyToIdentity(text).byteLength === 32;
  } catch {
    return false;
  }
}
