import { HomeserverError, StorageError, WalletError, type WalletFailureInterface } from '@synonymdev/react-native-paykit';

import { PaykitError, failureFrom, isSavedForLater, paymentFailureFrom, withPaykitErrors } from '../paykitErrors';
import { failure } from './fakeWallet';

/** Paykit's own WalletFailure exists only in native code. */
const failed = (code: string) => ({
  failure: { code: () => code, context: () => 'private text' } as WalletFailureInterface,
});

describe('failureFrom', () => {
  it.each([
    [new WalletError.RetryLater(failed('homeserver')), 'try-again'],
    [new WalletError.OutcomeUnknown(failed('transport_no_answer')), 'try-again'],
    [new WalletError.NotSent(failed('transport_refused')), 'try-again'],
    [new WalletError.NotSigner(), 'signer-elsewhere'],
    [new WalletError.EnrollmentConflict(), 'start-over'],
    [new WalletError.ApprovalRefused(), 'start-over'],
    [new WalletError.NeedsUser(failed('device_clock_off')), 'clock-wrong'],
    [new WalletError.NeedsUser(failed('app_removed')), 'removed'],
    [new WalletError.NeedsUser(failed('backup_unusable')), 'backup-unusable'],
    [new WalletError.NeedsUser(failed('backup_outdated')), 'backup-unusable'],
    [new WalletError.InvalidInput({ field: 'backup' }), 'backup-unusable'],
    [new HomeserverError.Unavailable(), 'try-again'],
    [new WalletError.UpdateRequired(), 'update-app'],
    [new WalletError.Storage({ failure: new StorageError.Full() }), 'storage'],
    [new StorageError.Corrupt(), 'storage'],
    [new WalletError.Recovery(failed('stopped')), 'unknown'],
    [new WalletError.NeedsUser(failed('scope_missing')), 'unknown'],
    // Only `enrol` knows whether a restore is still possible.
    [new WalletError.SignerRestoreRequired(), 'unknown'],
    [new Error('other'), 'unknown'],
  ])('%s is %s', (error, failure) => {
    expect(failureFrom(error)).toBe(failure);
  });
});

describe('paymentFailureFrom', () => {
  it.each([
    [new WalletError.RetryLater(failed('waiting_for_list')), 'waiting-for-list'],
    [new WalletError.NeedsUser(failed('waiting_for_list_clock_behind')), 'waiting-for-list'],
    [new WalletError.Permanent(failed('no_private_lists')), 'no-list'],
    [new WalletError.NotSent(failed('unsupported_endpoint')), 'cannot-pay-this'],
    [new WalletError.NotSent(failed('destination')), 'cannot-pay-this'],
    [new WalletError.NeedsUser(failed('transfer')), 'cannot-pay-this'],
    [new WalletError.NotSent(failed('recurring')), 'cannot-pay-this'],
    [new WalletError.NeedsUser(failed('blocked')), 'blocked'],
    [new WalletError.NeedsUser(failed('counterparty_blocked')), 'blocked'],
    [new WalletError.RetryLater(failed('payment_in_progress')), 'in-progress'],
    [new WalletError.RetryLater(failed('being_handled_by_other_wallet')), 'in-progress'],
    [new WalletError.Permanent(failed('already_paid')), 'already-paid'],
    [new WalletError.Permanent(failed('deadline_passed')), 'deadline-passed'],
    [new WalletError.Permanent(failed('rejected')), 'rejected'],
    [new WalletError.Permanent(failed('cancelled')), 'cancelled'],
    [new WalletError.NeedsUser(failed('destination_changed')), 'changed'],
    [new WalletError.NeedsUser(failed('public_endpoint_changed')), 'changed'],
    [new WalletError.NotSent(failed('no_destination')), 'changed'],
    [new WalletError.RetryLater(failed('transport')), 'offline'],
    [new WalletError.RetryLater(failed('dispatch_unavailable')), 'offline'],
    [new WalletError.RetryLater(failed('account_not_answering')), 'offline'],
    [new WalletError.RetryLater(failed('homeserver')), 'offline'],
    [new WalletError.RetryLater(failed('identity_unavailable')), 'offline'],
    [new WalletError.Permanent(failed('attempt_failed')), 'failed'],
    [new WalletError.OutcomeUnknown(failed('attempt_failed')), 'failed'],
    [new WalletError.NeedsUser(failed('may_be_paid')), 'unsure'],
    [new WalletError.NeedsUser(failed('may_be_paid_reconcile')), 'unsure'],
    // It may have taken effect, whatever its code says.
    [new WalletError.OutcomeUnknown(failed('dispatch_unavailable')), 'unsure'],
    [new WalletError.Closed(), 'unsure'],
    [new Error('other'), 'unsure'],
    [new WalletError.Permanent(failed('a_new_code')), 'other'],
    [new WalletError.NotSigner(), 'other'],
  ])('%s is %s', (error, paymentFailure) => {
    expect(paymentFailureFrom(error)).toBe(paymentFailure);
  });
});

it('knows a call that Paykit saved and sends later', () => {
  const keptBatch = new ArrayBuffer(16);
  expect(isSavedForLater(new WalletError.OutcomeUnknown(failure('kept_batches_ahead', { keptBatch })))).toBe(true);
  expect(isSavedForLater(new WalletError.OutcomeUnknown(failure('transport_no_answer')))).toBe(false);
  expect(isSavedForLater(new WalletError.Closed())).toBe(false);
  expect(isSavedForLater(new Error('other'))).toBe(false);
});

describe('withPaykitErrors', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => (warn = jest.spyOn(console, 'warn').mockImplementation(() => {})));
  afterEach(() => warn.mockRestore());

  it.each([
    [new WalletError.RetryLater(failed('homeserver')), 'RetryLater homeserver'],
    [new WalletError.Storage({ failure: new StorageError.InUse() }), 'Storage InUse'],
    [new WalletError.InvalidInput({ field: 'capabilities' }), 'InvalidInput capabilities'],
    [new WalletError.NotSigner(), 'NotSigner'],
    [new StorageError.Full(), 'StorageError Full'],
    [new Error('private text'), 'not a Paykit error'],
  ])('logs only the case and the code of %s', async (error, description) => {
    const action = withPaykitErrors(() => Promise.reject(error));
    await expect(action).rejects.toBeInstanceOf(PaykitError);
    expect(warn.mock.calls).toEqual([[`Paykit failed: ${description}`]]);
  });

  it('passes a PaykitError on as it is', async () => {
    const error = new PaykitError('signer-elsewhere');
    await expect(withPaykitErrors(() => Promise.reject(error))).rejects.toBe(error);
    expect(warn).not.toHaveBeenCalled();
  });
});
