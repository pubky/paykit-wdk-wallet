// Words for the state of the wallet's pubky, shared by the You tab and the
// setup screen. Pure, unit tested.
import type { BackupFailure, BackupStatus, ConnectFailure, PaykitState, PaykitStatus, StopReason } from '../../paykit/service';
import { relativeTime } from '../../ui/format';

type Failure = Extract<PaykitState, { state: 'failed' }>['failure'];

const WORKING_TEXT: Record<Extract<PaykitState, { state: 'working' }>['step'], string> = {
  'signing-in': 'Setting up your Pubky account…',
  connecting: 'Connecting to Pubky…',
  restoring: 'Bringing back your contacts and requests…',
  'signing-out': 'Signing out of Pubky…',
};

const CONNECTION_TEXT: Record<Extract<PaykitState, { state: 'ready' }>['connection'], string> = {
  connecting: 'Connecting to Pubky…',
  online: 'Connected to Pubky.',
  offline: "Can't reach Pubky right now. We'll keep trying.",
};

const STOPPED_TEXT: Record<StopReason, string> = {
  'other-device': 'Paused here, because another copy of this wallet took over.',
  'clock-wrong': "This phone's clock is wrong. Set the date and time to automatic, and we'll connect again.",
  storage: "Couldn't read or save Pubky data on this phone. Check that it has free space. We'll keep trying.",
  'account-problem': "Pubky can't use this account right now. We'll keep trying.",
};

const FAILURE_TEXT: Record<Failure, string> = {
  'code-refused': 'This invite code is wrong or already used. Check it, or use another one.',
  'already-exists': 'This wallet already has a Pubky account. Choose "I already have an account".',
  'no-account': 'This wallet has no Pubky account yet. Create one with an invite code.',
  'rate-limited': 'Too many attempts. Wait a minute, then try again.',
  unreachable: "Couldn't reach Pubky. Check your connection, then try again.",
  'try-again': "Couldn't connect to Pubky. Check your connection, then try again.",
  'start-over': "Connecting this wallet to your pubky didn't finish. Try again to start over.",
  'backup-unusable': "Your backup can't be restored on this phone. You can start over without it.",
  'clock-wrong': "This phone's clock is wrong. Set the date and time to automatic, then try again.",
  'update-app': 'A newer version of this app set up your pubky. Update the app, then try again.',
  storage: "Couldn't read or save Pubky data on this phone. Check that it has free space, then try again.",
  unknown: 'Something went wrong with Pubky. Try again.',
};

/** What is going on, as a sentence. */
export function pubkyStatusText(status: PaykitState): string {
  switch (status.state) {
    case 'not-set-up':
      return 'A pubky is a public key that people can know you by. Yours comes from this wallet.';
    case 'working':
      return WORKING_TEXT[status.step];
    case 'ready':
      return CONNECTION_TEXT[status.connection];
    case 'signer-elsewhere':
      return "Another app or device signs for your pubky, so this wallet can't connect yet.";
    case 'removed':
      return 'This wallet was removed from your pubky. Connect it again to use your pubky here.';
    case 'stopped':
      return STOPPED_TEXT[status.reason];
    case 'failed':
      return FAILURE_TEXT[status.failure];
  }
}

/** How the backup stands, as a sentence. */
export function backupText({ failing, lastBackupAtMs }: BackupStatus, nowMs: number): string {
  if (failing === 'other-app') return 'Not backed up. Your homeserver has a backup of another app, and we do not replace it.';
  if (failing) return "Can't back up right now. We'll keep trying.";
  return lastBackupAtMs === undefined ? 'Not backed up yet.' : `Backed up ${relativeTime(lastBackupAtMs, nowMs)}.`;
}

/** What a sign-out without a last backup loses. */
export function signOutWarning(failure: BackupFailure): { title: string; message: string } {
  switch (failure) {
    case 'paused':
      return {
        title: 'Sign out without a backup?',
        message:
          'Another copy of this wallet took over, so this phone makes no backups. If you sign out, you lose what you did here after that copy was made.',
      };
    case 'other-app':
      return {
        title: 'Sign out without a backup?',
        message:
          'The backup on your homeserver belongs to another app of your pubky, so we did not replace it. If you sign out, you lose the contacts and requests on this phone.',
      };
    case 'failed':
      return {
        title: "Couldn't save a backup",
        message:
          'If you sign out now, you lose what changed since your last backup. To keep it, cancel, and try again once Pubky is connected.',
      };
  }
}

/** Why this phone could not take over from the other copy. It stays paused then. */
export function takeBackProblem(failure: ConnectFailure): string {
  switch (failure) {
    case 'backup-unusable':
      return 'There is no backup that this phone can go on from. Use the other copy of this wallet.';
    case 'signer-elsewhere':
    case 'removed':
      return pubkyStatusText({ state: failure });
    default:
      return FAILURE_TEXT[failure];
  }
}

/** Whether the status says that something went wrong. */
export function isPubkyProblem({ state }: PaykitState): boolean {
  return state === 'failed' || state === 'stopped' || state === 'removed';
}

/** Whether the person can enter a code or sign in now. After a failure too, so that they can choose the other way in. */
export function needsSetupForm({ state, publicKey }: PaykitStatus): boolean {
  return !publicKey && state !== 'working';
}
