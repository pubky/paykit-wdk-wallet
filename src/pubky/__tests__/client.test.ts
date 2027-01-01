const mockConfigureClient = jest.fn();
jest.mock('@synonymdev/react-native-pubky', () => ({ configureClient: mockConfigureClient }));

const { ok, err } = jest.requireActual('@synonymdev/result');

/** A fresh module, as after an app start. */
function loadClient(): typeof import('../client') {
  jest.resetModules();
  return jest.requireActual('../client');
}

beforeEach(() => mockConfigureClient.mockReset());

it('configures the process-wide client once', async () => {
  mockConfigureClient.mockResolvedValue(ok(undefined));
  const { configurePubkyClient } = loadClient();
  await Promise.all([configurePubkyClient(), configurePubkyClient()]);
  await configurePubkyClient();

  expect(mockConfigureClient).toHaveBeenCalledTimes(1);
  expect(mockConfigureClient).toHaveBeenCalledWith({ requestTimeoutMs: 4000 });
});

it('reports a failure and tries again on the next call', async () => {
  mockConfigureClient.mockResolvedValueOnce(err('build failed')).mockResolvedValueOnce(ok(undefined));
  const { configurePubkyClient } = loadClient();
  await expect(configurePubkyClient()).rejects.toThrow('build failed');
  await expect(configurePubkyClient()).resolves.toBeUndefined();
});
