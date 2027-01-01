import { StorageError, WalletError, type WalletFailureInterface } from '@synonymdev/react-native-paykit';

import { EnrolmentError, enrolmentFailureFrom, withEnrolmentErrors } from '../enrolmentErrors';

/** Paykit's own WalletFailure exists only in native code. */
const failed = (code: string) => ({
  failure: { code: () => code, context: () => 'private text' } as WalletFailureInterface,
});

describe('enrolmentFailureFrom', () => {
  it.each([
    [new WalletError.RetryLater(failed('homeserver')), 'try-again'],
    [new WalletError.OutcomeUnknown(failed('transport_no_answer')), 'try-again'],
    [new WalletError.NotSent(failed('transport_refused')), 'try-again'],
    [new WalletError.NotSigner(), 'signer-elsewhere'],
    [new WalletError.EnrollmentConflict(), 'start-over'],
    [new WalletError.ApprovalRefused(), 'start-over'],
    [new WalletError.NeedsUser(failed('device_clock_off')), 'clock-wrong'],
    [new WalletError.NeedsUser(failed('app_removed')), 'removed'],
    [new WalletError.UpdateRequired(), 'update-app'],
    [new WalletError.Storage({ failure: new StorageError.Full() }), 'storage'],
    [new StorageError.Corrupt(), 'storage'],
    [new WalletError.Recovery(failed('stopped')), 'unknown'],
    [new WalletError.NeedsUser(failed('scope_missing')), 'unknown'],
    // Only `enrol` knows whether a restore is still possible.
    [new WalletError.SignerRestoreRequired(), 'unknown'],
    [new Error('other'), 'unknown'],
  ])('%s is %s', (error, failure) => {
    expect(enrolmentFailureFrom(error)).toBe(failure);
  });
});

describe('withEnrolmentErrors', () => {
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
    const action = withEnrolmentErrors(() => Promise.reject(error));
    await expect(action).rejects.toBeInstanceOf(EnrolmentError);
    expect(warn.mock.calls).toEqual([[`Paykit enrolment failed: ${description}`]]);
  });

  it('passes an EnrolmentError on as it is', async () => {
    const error = new EnrolmentError('signer-elsewhere');
    await expect(withEnrolmentErrors(() => Promise.reject(error))).rejects.toBe(error);
    expect(warn).not.toHaveBeenCalled();
  });
});
