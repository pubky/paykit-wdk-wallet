// Turns Paykit's errors into the few answers that the app treats differently.
import {
  HomeserverError,
  StorageError,
  WalletError,
  WalletError_Tags,
  type WalletFailureInterface,
} from '@synonymdev/react-native-paykit';

import type { PaymentFailure } from './peopleTypes';

export type PaykitFailure =
  /** A network or service problem. The same call can work later. */
  | 'try-again'
  /** Another app or device signs for the identity. Only the user may take that over. */
  | 'signer-elsewhere'
  /** This enrolment cannot go on. A retry by the user looks for a backup, and starts a new one if there is none. */
  | 'start-over'
  /** There is a backup, but it cannot be restored. Only the user may give it up. */
  | 'backup-unusable'
  /** The phone's clock is too far off to sign. */
  | 'clock-wrong'
  /** A newer version of the app wrote the signer's records. */
  | 'update-app'
  /** The user removed this app from the identity. */
  | 'removed'
  /** The encrypted database failed. */
  | 'storage'
  | 'unknown';

export class PaykitError extends Error {
  constructor(readonly failure: PaykitFailure) {
    super(`Paykit: ${failure}`);
    this.name = 'PaykitError';
  }
}

/** `backup-unusable` for the file on the homeserver, with the SHA-256 of its bytes as hex. */
export class UnusableBackupError extends PaykitError {
  constructor(readonly fileHash: string) {
    super('backup-unusable');
  }
}

/** Runs `action`, logs why it failed and throws that as a PaykitError. */
export async function withPaykitErrors<Result>(action: () => Promise<Result>): Promise<Result> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof PaykitError) throw error;
    logPaykitError(error);
    throw new PaykitError(failureFrom(error));
  }
}

export function failureFrom(error: unknown): PaykitFailure {
  if (error instanceof PaykitError) return error.failure;
  if (StorageError.instanceOf(error)) return 'storage';
  if (HomeserverError.instanceOf(error)) return 'try-again';
  if (!WalletError.instanceOf(error)) return 'unknown';

  const code = codeOf(error);
  if (code === 'device_clock_off') return 'clock-wrong';
  if (code === 'app_removed') return 'removed';
  if (code === 'backup_unusable' || code === 'backup_outdated') return 'backup-unusable';

  switch (error.tag) {
    case WalletError_Tags.RetryLater:
    case WalletError_Tags.OutcomeUnknown:
    case WalletError_Tags.NotSent:
      return 'try-again';
    case WalletError_Tags.NotSigner:
      return 'signer-elsewhere';
    case WalletError_Tags.EnrollmentConflict:
    case WalletError_Tags.ApprovalRefused:
      return 'start-over';
    case WalletError_Tags.UpdateRequired:
      return 'update-app';
    case WalletError_Tags.Storage:
      return 'storage';
    default:
      return 'unknown';
  }
}

/** Paykit's codes for a refused payment. The host guide lists them under "Wallet errors". */
const PAYMENT_FAILURES: Partial<Record<string, PaymentFailure>> = {
  waiting_for_list: 'waiting-for-list',
  waiting_for_list_clock_behind: 'waiting-for-list',
  no_private_lists: 'no-list',
  unsupported_endpoint: 'cannot-pay-this',
  destination: 'cannot-pay-this',
  // A preview fails with this only when our payment method refused the amount.
  transfer: 'cannot-pay-this',
  recurring: 'cannot-pay-this',
  blocked: 'blocked',
  counterparty_blocked: 'blocked',
  payment_in_progress: 'in-progress',
  being_handled_by_other_wallet: 'in-progress',
  already_paid: 'already-paid',
  deadline_passed: 'deadline-passed',
  rejected: 'rejected',
  cancelled: 'cancelled',
  destination_changed: 'changed',
  public_endpoint_changed: 'changed',
  no_destination: 'changed',
  transport: 'offline',
  dispatch_unavailable: 'offline',
  account_not_answering: 'offline',
  homeserver: 'offline',
  identity_unavailable: 'offline',
  may_be_paid: 'unsure',
  may_be_paid_reconcile: 'unsure',
};

/** Why a payment, or its preview, failed. `unsure` when money may have moved all the same. */
export function paymentFailureFrom(error: unknown): PaymentFailure {
  if (!WalletError.instanceOf(error)) return 'unsure';
  const code = codeOf(error);
  // It can come with every case, and always means that no money moved.
  if (code === 'attempt_failed') return 'failed';
  if (error.tag === WalletError_Tags.Closed || error.tag === WalletError_Tags.OutcomeUnknown) return 'unsure';
  return (code && PAYMENT_FAILURES[code]) || 'other';
}

/** Whether Paykit saved the call and sends it later by itself. Do not make the call again. */
export function isSavedForLater(error: unknown): boolean {
  return WalletError.instanceOf(error) && detailsOf(error)?.keptBatch() !== undefined;
}

/** Whether Paykit certainly did not do what the call asked for. After any other error it may have, or may do it later. */
export function isRefusal(error: unknown): boolean {
  if (!WalletError.instanceOf(error)) return false;
  switch (error.tag) {
    case WalletError_Tags.NeedsUser:
    // With a batch that goes out later, Paykit answers OutcomeUnknown instead.
    case WalletError_Tags.RetryLater:
    case WalletError_Tags.NotSent:
    case WalletError_Tags.Permanent:
    case WalletError_Tags.InvalidInput:
      return true;
    default:
      return false;
  }
}

export function logPaykitError(error: unknown): void {
  console.warn(`Paykit failed: ${describe(error)}`);
}

/** Only the case and its code: any other text could hold wallet data. */
function describe(error: unknown): string {
  if (StorageError.instanceOf(error)) return `StorageError ${error.tag}`;
  if (!WalletError.instanceOf(error)) return 'not a Paykit error';
  return [error.tag, codeOf(error)].filter(Boolean).join(' ');
}

/** Paykit's own name for what went wrong. Undefined for an error that has none. */
export function codeOf(error: unknown): string | undefined {
  if (!WalletError.instanceOf(error)) return undefined;
  switch (error.tag) {
    case WalletError_Tags.Storage:
      return error.inner.failure.tag;
    case WalletError_Tags.InvalidInput:
      return error.inner.field;
    default:
      return detailsOf(error)?.code();
  }
}

/** Paykit hides the fields of its errors from printing, so read them by name. */
function detailsOf(error: WalletError): WalletFailureInterface | undefined {
  switch (error.tag) {
    case WalletError_Tags.NeedsUser:
    case WalletError_Tags.RetryLater:
    case WalletError_Tags.OutcomeUnknown:
    case WalletError_Tags.NotSent:
    case WalletError_Tags.Permanent:
    case WalletError_Tags.Recovery:
      return error.inner.failure;
    default:
      return undefined;
  }
}
