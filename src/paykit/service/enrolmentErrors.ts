// Turns Paykit's errors into the few answers that the app treats differently.
import { StorageError, WalletError, WalletError_Tags } from '@synonymdev/react-native-paykit';

export type EnrolmentFailure =
  /** A network or service problem. The same call can work later. */
  | 'try-again'
  /** Another app or device signs for the identity. Only the user may take that over. */
  | 'signer-elsewhere'
  /** This enrolment cannot go on. A retry by the user starts a new one. */
  | 'start-over'
  /** The phone's clock is too far off to sign. */
  | 'clock-wrong'
  /** A newer version of the app wrote the signer's records. */
  | 'update-app'
  /** The user removed this app from the identity. */
  | 'removed'
  /** The encrypted database failed. */
  | 'storage'
  | 'unknown';

export class EnrolmentError extends Error {
  constructor(readonly failure: EnrolmentFailure) {
    super(`Paykit enrolment: ${failure}`);
    this.name = 'EnrolmentError';
  }
}

/** Runs `action`, logs why it failed and throws that as an EnrolmentError. */
export async function withEnrolmentErrors<Result>(action: () => Promise<Result>): Promise<Result> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof EnrolmentError) throw error;
    console.warn(`Paykit enrolment failed: ${describe(error)}`);
    throw new EnrolmentError(enrolmentFailureFrom(error));
  }
}

export function enrolmentFailureFrom(error: unknown): EnrolmentFailure {
  if (StorageError.instanceOf(error)) return 'storage';
  if (!WalletError.instanceOf(error)) return 'unknown';

  const code = codeOf(error);
  if (code === 'device_clock_off') return 'clock-wrong';
  if (code === 'app_removed') return 'removed';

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

/** Only the case and its code: any other text could hold wallet data. */
function describe(error: unknown): string {
  if (StorageError.instanceOf(error)) return `StorageError ${error.tag}`;
  if (!WalletError.instanceOf(error)) return 'not a Paykit error';
  return [error.tag, codeOf(error)].filter(Boolean).join(' ');
}

/** Paykit hides the fields of its errors from printing, so read them by name. */
function codeOf(error: WalletError): string | undefined {
  switch (error.tag) {
    case WalletError_Tags.NeedsUser:
    case WalletError_Tags.RetryLater:
    case WalletError_Tags.OutcomeUnknown:
    case WalletError_Tags.NotSent:
    case WalletError_Tags.Permanent:
    case WalletError_Tags.Recovery:
      return error.inner.failure.code();
    case WalletError_Tags.Storage:
      return error.inner.failure.tag;
    case WalletError_Tags.InvalidInput:
      return error.inner.field;
    default:
      return undefined;
  }
}
