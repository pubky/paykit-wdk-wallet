import { fetchBtcFeeRate, readEsplora } from '../esplora';

const realFetch = globalThis.fetch;
const fetchMock = jest.fn();
beforeEach(() => {
  globalThis.fetch = fetchMock.mockReset();
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

it('reads from the build’s esplora server', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ fastestFee: 1.2 }) });
  expect(await readEsplora('/tx/1')).toEqual({ fastestFee: 1.2 });
  expect(fetchMock.mock.calls[0][0]).toBe('https://mutinynet.com/api/tx/1');
  expect(await fetchBtcFeeRate()).toBe(2n);
});

it('tells an HTTP error apart from no answer', async () => {
  fetchMock.mockResolvedValue({ ok: false, status: 404 });
  await expect(readEsplora('/tx/1')).rejects.toMatchObject({ name: 'HttpStatusError', status: 404 });
  expect(await fetchBtcFeeRate()).toBeUndefined();

  fetchMock.mockRejectedValue(new TypeError('Network request failed'));
  await expect(readEsplora('/tx/1')).rejects.toThrow('Network request failed');
  await expect(fetchBtcFeeRate()).rejects.toThrow('Network request failed');
});
