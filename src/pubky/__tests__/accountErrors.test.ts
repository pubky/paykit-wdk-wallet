// The texts are built as pubky-core-ffi and pubky 0.20.0 build them.
import { AccountError, accountFailureFrom, hasNoHomeserver, signedUpWithoutSession } from '../accountErrors';

const answered = (status: string, body: string) =>
  `Request failed: Server responded with an error: ${status} - ${body}`;
const notSent =
  'Request failed: HTTP transport error: error sending request for url (https://host/auth/grant/signup?signup_token=CODE)';
const noRecord = 'Request failed: Invalid request/URI: could not resolve homeserver for 8pinxxgq';

describe('accountFailureFrom', () => {
  it.each([
    ['signup failure', answered('400 Bad Request', 'Token required'), 'code-refused'],
    ['signup failure', answered('401 Unauthorized', 'Invalid token'), 'code-refused'],
    ['signup failure', answered('401 Unauthorized', 'Token already used'), 'code-refused'],
    ['signup failure', answered('409 Conflict', 'User already exists'), 'already-exists'],
    ['signup failure', answered('429 Too Many Requests', 'Rate limit exceeded'), 'rate-limited'],
    ['signup failure', notSent, 'unreachable'],
    [
      'signup failure',
      'Pkarr operation failed: Failed to publish record to the DHT: publish query received no responses',
      'unreachable',
    ],
    ['Failed to sign in', noRecord, 'no-account'],
    ['Failed to sign in', answered('404 Not Found', 'Not Found'), 'no-account'],
    ['Failed to sign in', answered('429 Too Many Requests', 'Rate limit exceeded'), 'rate-limited'],
    ['Failed to sign in', notSent, 'unreachable'],
    [
      'Failed to get homeserver',
      'Pkarr operation failed: Failed to resolve the DHT record: resolve query received no responses',
      'unreachable',
    ],
    [
      'Failed to republish homeserver',
      'Pkarr operation failed: Failed to publish record to the DHT: DHT publish queried no nodes',
      'unreachable',
    ],
    // A wrong clock on the phone, not a bad code.
    ['signup failure', answered('401 Unauthorized', 'Invalid grant: expired'), 'unknown'],
    ['signup failure', answered('404 Not Found', 'Not Found'), 'unknown'],
    ['signup failure', answered('500 Internal Server Error', 'Internal server error'), 'unknown'],
    ['Failed to get homeserver', 'Pkarr operation failed: Pkarr record is malformed or missing required data: x', 'unknown'],
  ])('%s: %s is %s', (call, cause, failure) => {
    expect(accountFailureFrom(`${call}: ${cause}`)).toBe(failure);
  });

  it('reads only the fixed part of the text, never what the server wrote', () => {
    const quoted = answered('409 Conflict', 'User already exists');
    expect(accountFailureFrom(`signup failure: ${answered('500 Internal Server Error', quoted)}`)).toBe('unknown');
    expect(accountFailureFrom(quoted)).toBe('unknown');
    expect(accountFailureFrom('')).toBe('unknown');
  });
});

describe('hasNoHomeserver', () => {
  it('accepts the exact text only', () => {
    expect(hasNoHomeserver('No homeserver found for this public key')).toBe(true);
    expect(hasNoHomeserver('Failed to get homeserver: No homeserver found for this public key')).toBe(false);
    expect(hasNoHomeserver('Invalid public key: x')).toBe(false);
  });
});

describe('signedUpWithoutSession', () => {
  it('tells a finished sign-up from a failed one', () => {
    expect(signedUpWithoutSession(`signup succeeded but sign in failed: ${notSent}`)).toBe(true);
    expect(signedUpWithoutSession(`signup failure: ${notSent}`)).toBe(false);
  });
});

it('AccountError carries only the kind of failure', () => {
  const error = new AccountError('code-refused');
  expect(error).toBeInstanceOf(AccountError);
  expect(error.failure).toBe('code-refused');
  expect(error.message).toBe('Pubky account: code-refused');
});
