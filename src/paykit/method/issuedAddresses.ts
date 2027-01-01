// Gives out Bitcoin addresses, and remembers who got which.
//
// A Bitcoin payment does not say who made it. The app knows only because every
// address goes to one payer, for one payment. So an address is never given out
// twice, also not when its request expired, after a sign-out, or when the phrase
// was replaced and restored again on this phone.
import { createSerialQueue } from '../../serialQueue';
import { getHighestIssuedAddress, saveHighestIssuedAddress } from '../../settings/appSettings';
import type { SqlDatabase } from '../store';
// Not from ../store: that loads expo-sqlite, which unit tests do not have.
import { outsideTransaction } from '../store/transaction';
import { withTimeLimit } from './timeLimit';

/** What an address is given out in: one Payment Request, or one version of a Private Payment List. */
export type AddressPurpose = 'request' | 'list';

/** What issuing needs to know about addresses. */
export type AddressSource = {
  /** The address of a Bitcoin account. */
  addressAt(accountIndex: number): Promise<string>;
  /** Whether the chain or the mempool has any transaction of the address. Throws when it cannot say. */
  hasTransactions(address: string): Promise<boolean>;
  /** The address's output script, as lowercase hex. */
  scriptOf(address: string): string;
};

export const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS issued_addresses (
  account_index INTEGER PRIMARY KEY,
  script TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL,
  payer TEXT NOT NULL,
  purpose TEXT NOT NULL,
  issued_at INTEGER NOT NULL
)`;

/** Somebody may have got these after the last backup, and a restored phone does not know it. */
const RESTORE_SKIP = 10;

/** Saved instead of an index after a restore that found no address on record. The next `issue` skips the addresses then. */
const SKIP_OWED = -1;

/** How many unused addresses in a row end the search for the used ones. More than the usual 20, because each restore skips some. */
const GAP = 40;

/** WDK has no limit of its own, and one call without an answer would block every later address. */
const ADDRESS_LIMIT_MS = 5_000;

export class IssuedAddresses {
  private readonly inTurn = createSerialQueue();

  constructor(
    private readonly database: SqlDatabase,
    private readonly source: AddressSource,
  ) {
    outsideTransaction(database, () => database.exec(CREATE_TABLE));
  }

  /**
   * A new address for one payment of `payer`, a bare z-base-32 pubky. The
   * record is on disk when this returns.
   */
  issue(payer: string, purpose: AddressPurpose): Promise<string> {
    return this.inTurn(async () => {
      const spendingAddress = await this.addressAt(0);
      // After a reinstall the phone has no record of the addresses it gave out. The chain shows the paid ones.
      let accountIndex = this.highestIndex(spendingAddress);
      if (accountIndex === 0) {
        const skip = getHighestIssuedAddress(spendingAddress) === SKIP_OWED ? RESTORE_SKIP : 0;
        accountIndex = (await this.highestUsedIndex()) + skip;
      }
      for (;;) {
        accountIndex += 1;
        const address = await this.addressAt(accountIndex);
        const used = await this.source.hasTransactions(address);
        // Before the record: a crash in between only skips an address.
        saveHighestIssuedAddress(spendingAddress, accountIndex);
        if (used) continue;
        this.record(accountIndex, address, payer, purpose);
        return address;
      }
    });
  }

  /**
   * The highest account index whose address was given out, for the backup. 0 when
   * there is none on record, also while a skip is owed: a restore of 0 owes it again.
   */
  async highest(): Promise<number> {
    return this.highestIndex(await this.addressAt(0));
  }

  /** Call it on every restore, with the highest index in the backup. It does not need the Bitcoin server. */
  skipAfterRestore(highestInBackup: number): Promise<void> {
    return this.inTurn(async () => {
      const spendingAddress = await this.addressAt(0);
      const highest = Math.max(this.highestIndex(spendingAddress), highestInBackup);
      // Without any record, a number here would keep `issue` from looking at the chain.
      saveHighestIssuedAddress(spendingAddress, highest === 0 ? SKIP_OWED : highest + RESTORE_SKIP);
    });
  }

  /** Whether the address with this output script was given to `payer` in a Private Payment List. */
  wasGivenInList(payer: string, script: string): boolean {
    const row = outsideTransaction(this.database, () =>
      this.database.get(`SELECT 1 FROM issued_addresses WHERE script = ? AND payer = ? AND purpose = 'list'`, [script, payer]),
    );
    return row !== undefined;
  }

  private addressAt(accountIndex: number): Promise<string> {
    return withTimeLimit(ADDRESS_LIMIT_MS, () => this.source.addressAt(accountIndex));
  }

  /** 0 when there is none on record: account 0 is the spending account, so the first address is that of account 1. */
  private highestIndex(spendingAddress: string): number {
    const row = outsideTransaction(this.database, () =>
      this.database.get<{ highest: number | null }>('SELECT MAX(account_index) AS highest FROM issued_addresses'),
    );
    return Math.max(row?.highest ?? 0, getHighestIssuedAddress(spendingAddress));
  }

  /** 0 when the chain knows none of the first addresses. */
  private async highestUsedIndex(): Promise<number> {
    let highest = 0;
    for (let index = 1; index <= highest + GAP; index += 1) {
      if (await this.source.hasTransactions(await this.addressAt(index))) highest = index;
    }
    return highest;
  }

  private record(accountIndex: number, address: string, payer: string, purpose: AddressPurpose): void {
    const script = this.source.scriptOf(address);
    outsideTransaction(this.database, () =>
      this.database.run(
        'INSERT INTO issued_addresses (account_index, script, address, payer, purpose, issued_at) VALUES (?, ?, ?, ?, ?, ?)',
        [accountIndex, script, address, payer, purpose, Date.now()],
      ),
    );
  }
}
