import { HomeserverError, HomeserverError_Tags } from '@synonymdev/react-native-paykit';
import type { PubkyErrorDetails } from '@synonymdev/react-native-pubky';

import { isNotFound, isSessionRejected, toReadError, toWriteError } from '../homeserverErrors';
import { pubkyError } from './fakePubkyClient';

const { Refused, Timeout, TooLarge, Unavailable } = HomeserverError_Tags;

// Every kind of PubkyError in react-native-pubky 0.16.0, and the statuses that matter.
const CASES: [PubkyErrorDetails, read: HomeserverError_Tags, write: HomeserverError_Tags][] = [
  [{ kind: 'server', status: 304 }, Unavailable, Timeout],
  [{ kind: 'server', status: 400 }, Unavailable, Unavailable],
  [{ kind: 'server', status: 401 }, Unavailable, Unavailable],
  [{ kind: 'server', status: 403 }, Refused, Refused],
  [{ kind: 'server', status: 404 }, Unavailable, Unavailable],
  [{ kind: 'server', status: 408 }, Unavailable, Timeout],
  [{ kind: 'server', status: 413 }, Unavailable, Unavailable],
  [{ kind: 'server', status: 429 }, Unavailable, Unavailable],
  [{ kind: 'server', status: 500 }, Unavailable, Timeout],
  [{ kind: 'server', status: 502 }, Unavailable, Timeout],
  [{ kind: 'server', status: 503 }, Unavailable, Timeout],
  [{ kind: 'server', status: 504 }, Unavailable, Timeout],
  [{ kind: 'server', status: 507 }, Unavailable, Unavailable],
  [{ kind: 'server' }, Unavailable, Timeout],
  [{ kind: 'transport' }, Unavailable, Timeout],
  [{ kind: 'validation' }, Unavailable, Unavailable],
  [{ kind: 'parse' }, Unavailable, Unavailable],
  [{ kind: 'build' }, Unavailable, Unavailable],
  [{ kind: 'pkarr', retryable: true }, Unavailable, Unavailable],
  [{ kind: 'authentication', expired: true }, Unavailable, Unavailable],
  [{ kind: 'credentialRefresh' }, Unavailable, Unavailable],
  [{ kind: 'credentialRefresh', status: 403 }, Unavailable, Unavailable],
  [{ kind: 'credentialRefresh', status: 500 }, Unavailable, Unavailable],
  [{ kind: 'decodeJson' }, Unavailable, Timeout],
  [{ kind: 'state' }, Unavailable, Timeout],
  [{ kind: 'oversized', limit: '1024' }, TooLarge, Timeout],
  [{ kind: 'unknown' }, Unavailable, Timeout],
];

it.each(CASES)('maps %j for a read to %s and for a write to %s', (details, read, write) => {
  const error = pubkyError(details);
  expect(toReadError(error).tag).toBe(read);
  expect(toWriteError(error).tag).toBe(write);
});

it.each([new Error('plain'), 'text'])('maps %p, which no client should throw', (thrown) => {
  expect(toReadError(thrown).tag).toBe(Unavailable);
  expect(toWriteError(thrown).tag).toBe(Timeout);
});

it('keeps an error that is already a HomeserverError', () => {
  const error = new HomeserverError.Refused();
  expect(toReadError(error)).toBe(error);
  expect(toWriteError(error)).toBe(error);
});

it('passes the limit on', () => {
  expect(toReadError(pubkyError({ kind: 'oversized', limit: '1024' }))).toMatchObject({ inner: { limit: 1024n } });
});

it('tells a 404 of a file or grant from a failed refresh', () => {
  expect(isNotFound(pubkyError({ kind: 'server', status: 404 }))).toBe(true);
  expect(isNotFound(pubkyError({ kind: 'credentialRefresh', status: 404 }))).toBe(false);
});

it.each<[PubkyErrorDetails, boolean]>([
  [{ kind: 'server', status: 401 }, true],
  [{ kind: 'server', status: 404 }, true],
  [{ kind: 'credentialRefresh', status: 401 }, true],
  [{ kind: 'authentication' }, true],
  [{ kind: 'server', status: 403 }, false],
  [{ kind: 'server', status: 429 }, false],
  [{ kind: 'credentialRefresh' }, false],
  [{ kind: 'transport' }, false],
])('reads %j as a rejected session: %s', (details, rejected) => {
  expect(isSessionRejected(pubkyError(details))).toBe(rejected);
});
