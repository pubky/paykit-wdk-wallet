// Signing for the identity. One app or device at a time may do it, and this
// wallet does, because it holds the identity key. The signer ID proves that it
// is the same signer as before.
import {
  AppApprovalOutcome,
  WalletError,
  WalletError_Tags,
  type WalletHostInterface,
} from '@synonymdev/react-native-paykit';

import type { PubkyIdentity } from '../../pubky/identity';
import { toBuffer, toHex } from './bytes';
import { grantApprover } from './grantApprover';
import { PaykitError } from './paykitErrors';
import type { loadSigner, saveSignerId } from './signerIdStorage';

export type SignerSetup = {
  host: Pick<WalletHostInterface, 'restoreOwnSigner' | 'takeOverSigning' | 'resumeAppApprovals'>;
  loadSigner: typeof loadSigner;
  saveSignerId: typeof saveSignerId;
};

/**
 * Makes `call`. If this phone has to be restored as the signer first, does that
 * and repeats the call once, not in a loop. This never takes the role from
 * another device.
 */
export async function withSignerRestore<Result>(
  setup: SignerSetup,
  identity: PubkyIdentity,
  call: () => Promise<Result>,
): Promise<Result> {
  try {
    return await call();
  } catch (error) {
    if (!needsRestore(error)) throw error;
    await restoreSigner(setup, identity);
    return call();
  }
}

async function restoreSigner({ host, loadSigner, saveSignerId }: SignerSetup, identity: PubkyIdentity): Promise<void> {
  const saved = await loadSigner(identity.publicKey);
  if (!saved) throw new PaykitError('signer-elsewhere');
  const { signerId } = await host.restoreOwnSigner(secretOf(identity), toBuffer(saved.id));
  await saveSignerId(identity.publicKey, toHex(signerId));
}

/**
 * Takes signing over from another app or device. Call this only when the user
 * asks for it: two phones that did it by themselves would do it in turns.
 */
export async function takeOverSigning({ host, saveSignerId }: SignerSetup, identity: PubkyIdentity): Promise<void> {
  const { signerId } = await host.takeOverSigning(secretOf(identity));
  await saveSignerId(identity.publicKey, toHex(signerId));
}

/**
 * The signer's periodic work, such as renewing this app's own certificate.
 * Returns whether nothing is left to do for now.
 */
export async function resumeAppApprovals(setup: SignerSetup, identity: PubkyIdentity): Promise<boolean> {
  const result = await withSignerRestore(setup, identity, async () => {
    const resumed = await setup.host.resumeAppApprovals(secretOf(identity), grantApprover);
    if (needsRestore(resumed.periodicWorkError)) throw resumed.periodicWorkError;
    return resumed;
  });

  const signerId = toHex(result.signerId);
  const saved = await setup.loadSigner(identity.publicKey);
  if (signerId !== saved?.id) await setup.saveSignerId(identity.publicKey, signerId);
  return !result.periodicWorkError && result.approvals.every(({ outcome }) => outcome !== AppApprovalOutcome.Pending);
}

/** Not a copy: whoever made the identity clears these bytes. */
export function secretOf({ secret }: PubkyIdentity): ArrayBuffer {
  return secret.buffer as ArrayBuffer;
}

/**
 * NotSigner too: a phone that was restored from a backup has the signer's ID,
 * but not its records, and Paykit does not know that ID.
 */
function needsRestore(error: unknown): boolean {
  // instanceOf throws for undefined.
  if (!error || !WalletError.instanceOf(error)) return false;
  return error.tag === WalletError_Tags.SignerRestoreRequired || error.tag === WalletError_Tags.NotSigner;
}
