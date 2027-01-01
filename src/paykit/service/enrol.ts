// Enrols this wallet as a Paykit app of the user's identity. The wallet holds
// the identity key, so it approves its own request.
//
// Each step is saved before the next one starts. After a crash or a lost
// connection, call `enrol` again: it goes on with the same enrolment and never
// makes a second app.
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  WalletError,
  WalletError_Tags,
  WalletScopes,
  type NativeWalletInterface,
  type SelfEnrollmentApproval,
  type WalletEnrollmentInterface,
  type WalletHostInterface,
} from '@synonymdev/react-native-paykit';

import { DISPATCH_ORIGIN, PUBKY_CLIENT_ID } from '../../config/paykit';
import type { PubkyIdentity } from '../../pubky/identity';
import { EnrolmentError, withEnrolmentErrors } from './enrolmentErrors';
import type { EnrolmentRecordAt, EnrolmentRecords } from './enrolmentRecord';
import type { loadSignerId, saveSignerId } from './signerIdStorage';

const SCOPES = WalletScopes.create({ pay: true, request: true });

export type EnrolmentSetup = {
  enrollment: WalletEnrollmentInterface;
  host: Pick<
    WalletHostInterface,
    'approveOwnEnrollment' | 'completeEnrollment' | 'load' | 'restoreOwnSigner' | 'takeOverSigning'
  >;
  records: EnrolmentRecords;
  loadSignerId: typeof loadSignerId;
  saveSignerId: typeof saveSignerId;
  /** Must be cryptographically secure: one value becomes a secret. */
  randomBytes: (length: number) => Uint8Array;
};

/**
 * Starts the enrolment, or goes on with the one on record, and returns the
 * open wallet. Throws an EnrolmentError. Run one call at a time, and shut the
 * wallet down before the next one.
 */
export function enrol(setup: EnrolmentSetup, identity: PubkyIdentity): Promise<NativeWalletInterface> {
  return withEnrolmentErrors(async () => {
    let record = setup.records.load(identity.publicKey) ?? start(setup, identity.publicKey);
    if (record.step === 'started') record = await prepare(setup, record);
    if (record.step === 'prepared') record = await approve(setup, record, identity);
    if (record.step === 'joined') return setup.host.load(toBuffer(record.appId));
    return complete(setup, record);
  });
}

/**
 * Makes this phone the identity's signer again after Paykit answered
 * SignerRestoreRequired. Make the refused call again once after this, not in
 * a loop. It never takes the role from another device.
 */
export function restoreSigner(setup: EnrolmentSetup, identity: PubkyIdentity): Promise<void> {
  return withEnrolmentErrors(async () => {
    const savedId = await setup.loadSignerId(identity.publicKey);
    if (!savedId) throw new EnrolmentError('signer-elsewhere');
    const { signerId } = await setup.host.restoreOwnSigner(secretOf(identity), toBuffer(savedId));
    await setup.saveSignerId(identity.publicKey, toHex(signerId));
  });
}

/**
 * Takes signing over from another app or device. Call this only when the user
 * asks for it: two phones that did it by themselves would do it in turns.
 */
export function takeOverSigning(setup: EnrolmentSetup, identity: PubkyIdentity): Promise<void> {
  return withEnrolmentErrors(async () => {
    const { signerId } = await setup.host.takeOverSigning(secretOf(identity));
    await setup.saveSignerId(identity.publicKey, toHex(signerId));
  });
}

function start({ records, randomBytes }: EnrolmentSetup, publicKey: string): EnrolmentRecordAt<'started'> {
  const record = { step: 'started', publicKey, reference: bytesToHex(randomBytes(16)) } as const;
  records.save(record);
  return record;
}

async function prepare(
  { enrollment, records, randomBytes }: EnrolmentSetup,
  { publicKey, reference }: EnrolmentRecordAt<'started'>,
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
  const record = { step: 'prepared', publicKey, reference, auth } as const;
  records.save(record);
  return record;
}

/** Every call in here can be repeated with the same values. */
async function approve(
  setup: EnrolmentSetup,
  { publicKey, reference, auth }: EnrolmentRecordAt<'prepared'>,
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
  const approveRequest = () =>
    host.approveOwnEnrollment(
      secretOf(identity),
      DISPATCH_ORIGIN,
      signedRequest,
      auth.clientId,
      clientKey,
      auth.capabilities,
      authSecret,
    );

  let approval: SelfEnrollmentApproval;
  try {
    approval = await approveRequest();
  } catch (error) {
    const needsRestore = WalletError.instanceOf(error) && error.tag === WalletError_Tags.SignerRestoreRequired;
    if (!needsRestore) throw error;
    await restoreSigner(setup, identity);
    approval = await approveRequest();
  }
  await saveSignerId(publicKey, toHex(approval.signerId));
  await enrollment.acceptApproval(toBuffer(reference), approval.identity, approval.claim);

  // Saved before the app joins, because prepareEnrollment refuses a joined one.
  const record = { step: 'accepted', publicKey, reference } as const;
  records.save(record);
  return record;
}

async function complete(
  { host, records }: EnrolmentSetup,
  { publicKey, reference }: EnrolmentRecordAt<'accepted'>,
): Promise<NativeWalletInterface> {
  const wallet = await host.completeEnrollment(toBuffer(reference));
  try {
    records.save({ step: 'joined', publicKey, appId: toHex(await wallet.appId()) });
  } catch (error) {
    // The caller gets no wallet to close, and an open one would block the retry.
    await wallet.shutdown();
    throw error;
  }
  return wallet;
}

/** Not a copy: whoever made the identity clears these bytes. */
function secretOf({ secret }: PubkyIdentity): ArrayBuffer {
  return secret.buffer as ArrayBuffer;
}

function toBuffer(hex: string): ArrayBuffer {
  return new Uint8Array(hexToBytes(hex)).buffer;
}

function toHex(bytes: ArrayBuffer): string {
  return bytesToHex(new Uint8Array(bytes));
}
