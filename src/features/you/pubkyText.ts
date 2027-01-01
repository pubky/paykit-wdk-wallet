// Words for the state of the wallet's pubky, shared by the You tab and the
// setup screen. Pure, unit tested.
import type { PaykitState, StopReason } from '../../paykit/service';

type Failure = Extract<PaykitState, { state: 'failed' }>['failure'];

const WORKING_TEXT: Record<Extract<PaykitState, { state: 'working' }>['step'], string> = {
  'signing-in': 'Setting up your Pubky account…',
  connecting: 'Connecting to Pubky…',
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
  'signer-elsewhere': 'Another app or device signs for your pubky.',
  'start-over': "Connecting this wallet to your pubky didn't finish. Try again to start over.",
  'clock-wrong': "This phone's clock is wrong. Set the date and time to automatic, then try again.",
  'update-app': 'A newer version of this app set up your pubky. Update the app, then try again.',
  removed: 'This wallet was removed from your pubky.',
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

/** Whether the status says that something went wrong. */
export function isPubkyProblem({ state }: PaykitState): boolean {
  return state === 'failed' || state === 'stopped' || state === 'removed';
}

/** Whether the same attempt would fail again: the person must enter a code or choose the other way in. */
export function needsSetupForm(status: PaykitState): boolean {
  if (status.state !== 'failed') return status.state === 'not-set-up';
  return ['code-refused', 'already-exists', 'no-account'].includes(status.failure);
}
