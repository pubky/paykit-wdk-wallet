import type { BackupStatus, PaykitState } from '../../../paykit/service';
import { backupText, isPubkyProblem, needsSetupForm, pubkyStatusText, signOutWarning, takeBackProblem } from '../pubkyText';

const failed = (failure: Extract<PaykitState, { state: 'failed' }>['failure']): PaykitState => ({ state: 'failed', failure });

describe('pubkyStatusText', () => {
  it.each<[PaykitState, string]>([
    [{ state: 'working', step: 'signing-in' }, 'Setting up your Pubky account…'],
    [{ state: 'working', step: 'restoring' }, 'Bringing back your contacts and requests…'],
    [{ state: 'working', step: 'signing-out' }, 'Signing out of Pubky…'],
    [{ state: 'ready', connection: 'online' }, 'Connected to Pubky.'],
    [{ state: 'ready', connection: 'offline' }, "Can't reach Pubky right now. We'll keep trying."],
    [{ state: 'signer-elsewhere' }, "Another app or device signs for your pubky, so this wallet can't connect yet."],
    [{ state: 'stopped', reason: 'other-device' }, 'Paused here, because another copy of this wallet took over.'],
    [failed('code-refused'), 'This invite code is wrong or already used. Check it, or use another one.'],
    [failed('backup-unusable'), "Your backup can't be restored on this phone. You can start over without it."],
    [failed('unreachable'), "Couldn't reach Pubky. Check your connection, then try again."],
  ])('describes %j', (state, text) => {
    expect(pubkyStatusText(state)).toBe(text);
  });
});

describe('backupText', () => {
  const now = 10 * 60_000;
  it.each<[BackupStatus, string]>([
    [{ failing: false }, 'Not backed up yet.'],
    [{ failing: false, lastBackupAtMs: now }, 'Backed up just now.'],
    [{ failing: false, lastBackupAtMs: now - 5 * 60_000 }, 'Backed up 5m ago.'],
    // Newer than the screen's clock, which moves once a minute.
    [{ failing: false, lastBackupAtMs: now + 30_000 }, 'Backed up just now.'],
    [{ failing: 'failed' }, "Can't back up right now. We'll keep trying."],
    [{ failing: 'failed', lastBackupAtMs: now }, "Can't back up right now. We'll keep trying."],
    [{ failing: 'other-app' }, 'Not backed up. Your homeserver has a backup of another app, and we do not replace it.'],
  ])('describes %j', (status, text) => {
    expect(backupText(status, now)).toBe(text);
  });
});

describe('signOutWarning', () => {
  it.each([
    ['failed', /try again once Pubky is connected/],
    ['other-app', /belongs to another app of your pubky/],
    ['paused', /you lose what you did here after that copy was made/],
  ] as const)('says what is lost when the backup is missing: %s', (failure, text) => {
    expect(signOutWarning(failure).message).toMatch(text);
  });
});

describe('takeBackProblem', () => {
  it('does not offer to start over, because the other copy still works', () => {
    expect(takeBackProblem('backup-unusable')).toMatch(/Use the other copy/);
    expect(takeBackProblem('backup-unusable')).not.toMatch(/start over/);
  });

  it('otherwise says what the status says', () => {
    expect(takeBackProblem('try-again')).toBe(pubkyStatusText(failed('try-again')));
    expect(takeBackProblem('removed')).toBe(pubkyStatusText({ state: 'removed' }));
  });
});

describe('isPubkyProblem', () => {
  it('is true only when something went wrong', () => {
    expect(isPubkyProblem(failed('unknown'))).toBe(true);
    expect(isPubkyProblem({ state: 'stopped', reason: 'clock-wrong' })).toBe(true);
    expect(isPubkyProblem({ state: 'removed' })).toBe(true);
    expect(isPubkyProblem({ state: 'ready', connection: 'offline' })).toBe(false);
    expect(isPubkyProblem({ state: 'signer-elsewhere' })).toBe(false);
  });
});

describe('needsSetupForm', () => {
  it('is needed before the first setup, and not while it runs', () => {
    expect(needsSetupForm({ state: 'not-set-up' })).toBe(true);
    expect(needsSetupForm({ state: 'working', step: 'signing-in' })).toBe(false);
  });

  it.each(['code-refused', 'unreachable', 'storage', 'unknown'] as const)('is needed after %s only without a pubky', (failure) => {
    expect(needsSetupForm(failed(failure))).toBe(true);
    expect(needsSetupForm({ ...failed(failure), publicKey: 'ana' })).toBe(false);
  });
});
