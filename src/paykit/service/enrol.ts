// Enrols this wallet as a Paykit app of the user's identity. The wallet holds
// the identity key, so it approves its own request.
//
// Each step is saved before the next one starts. After a crash or a lost
// connection, call `enrol` again: it goes on with the same enrolment and never
// makes a second app.
import { bytesToHex } from '@noble/hashes/utils';
import {
  WalletScopes,
  type NativeWalletInterface,
  type WalletEnrollmentInterface,
  type WalletHostInterface,
} from '@synonymdev/react-native-paykit';

import { DISPATCH_ORIGIN, PUBKY_CLIENT_ID } from '../../config/paykit';
import type { PubkyIdentity } from '../../pubky/identity';
import { toBuffer, toHex } from './bytes';
import type { EnrolmentRecord, EnrolmentRecordAt, EnrolmentRecords } from './enrolmentRecord';
import { withPaykitErrors } from './paykitErrors';
import { secretOf, withSignerRestore, type SignerSetup } from './signer';

const SCOPES = WalletScopes.create({ pay: true, request: true, manageContacts: true });

export type EnrolmentSetup = SignerSetup & {
  enrollment: WalletEnrollmentInterface;
  host: Pick<WalletHostInterface, 'approveOwnEnrollment' | 'completeEnrollment' | 'load'>;
  records: EnrolmentRecords;
  /** Must be cryptographically secure: one value becomes a secret. */
  randomBytes: (length: number) => Uint8Array;
};

/**
 * Starts the enrolment, or goes on with the one on record, and returns the
 * open wallet. Throws a PaykitError. Run one call at a time, and shut the
 * wallet down before the next one.
 */
export function enrol(setup: EnrolmentSetup, identity: PubkyIdentity): Promise<NativeWalletInterface> {
  return withPaykitErrors(async () => {
    let record = setup.records.load(identity.publicKey) ?? startRecord(setup, identity.publicKey);
    if (record.step === 'started') record = await prepare(setup, record);
    if (record.step === 'prepared') record = await approve(setup, record, identity);
    if (record.step === 'joined') return setup.host.load(toBuffer(record.appId));
    return complete(setup, record);
  });
}

/**
 * Puts a new enrolment on record, in place of any other. With `startedOver`, the
 * new app replaces the backup, whatever that is.
 */
export function startRecord(
  { records, randomBytes }: Pick<EnrolmentSetup, 'records' | 'randomBytes'>,
  publicKey: string,
  startedOver?: true,
): EnrolmentRecordAt<'started'> {
  const record = { step: 'started', publicKey, reference: bytesToHex(randomBytes(16)), startedOver } as const;
  records.save(record);
  return record;
}

async function prepare(
  { enrollment, records, randomBytes }: EnrolmentSetup,
  { publicKey, reference, startedOver }: EnrolmentRecordAt<'started'>,
): Promise<EnrolmentRecordAt<'prepared'>> {
  const { capabilities } = await enrollment.beginEnrollment(toBuffer(reference), SCOPES);
  const auth = {
    clientId: PUBKY_CLIENT_ID,
    // A separate signer app would read a real key here. Without one, Paykit
    // only compares these bytes, so random ones will do.
    clientKey: bytesToHex(randomBytes(32)),
    capabilities,
    authSecret: bytesToHex(randomBytes(32)),
    scopes: SCOPES,
  };
  const record = { step: 'prepared', publicKey, reference, auth, startedOver } as const;
  records.save(record);
  return record;
}

/** Every call in here can be repeated with the same values. */
async function approve(
  setup: EnrolmentSetup,
  { publicKey, reference, auth, startedOver }: EnrolmentRecordAt<'prepared'>,
  identity: PubkyIdentity,
): Promise<EnrolmentRecordAt<'accepted'>> {
  const { enrollment, host, records, saveSignerId } = setup;
  const clientKey = toBuffer(auth.clientKey);
  const authSecret = toBuffer(auth.authSecret);

  const { signedRequest } = await enrollment.prepareEnrollment(
    toBuffer(reference),
    auth.clientId,
    clientKey,
    auth.capabilities,
    authSecret,
    auth.scopes,
  );
  const approval = await withSignerRestore(setup, identity, () =>
    host.approveOwnEnrollment(
      secretOf(identity),
      DISPATCH_ORIGIN,
      signedRequest,
      auth.clientId,
      clientKey,
      auth.capabilities,
      authSecret,
    ),
  );
  await saveSignerId(publicKey, toHex(approval.signerId));
  await enrollment.acceptApproval(toBuffer(reference), approval.identity, approval.claim);

  // Saved before the app joins, because prepareEnrollment refuses a joined one.
  const record = { step: 'accepted', publicKey, reference, startedOver } as const;
  records.save(record);
  return record;
}

async function complete(
  { host, records }: EnrolmentSetup,
  { publicKey, reference, startedOver }: EnrolmentRecordAt<'accepted'>,
): Promise<NativeWalletInterface> {
  return saveJoined(records, publicKey, await host.completeEnrollment(toBuffer(reference)), { startedOver });
}

/** Puts the app of the open wallet on record, so that the next launch loads it. */
export async function saveJoined(
  records: EnrolmentRecords,
  publicKey: string,
  wallet: NativeWalletInterface,
  more: Pick<EnrolmentRecord, 'startedOver' | 'restoredAtMs'>,
): Promise<NativeWalletInterface> {
  try {
    records.save({ step: 'joined', publicKey, appId: toHex(await wallet.appId()), ...more });
  } catch (error) {
    // The caller gets no wallet to close, and an open one would block the retry.
    await wallet.shutdown();
    throw error;
  }
  return wallet;
}
