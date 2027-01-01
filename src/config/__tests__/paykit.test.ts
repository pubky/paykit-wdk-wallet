import { DISPATCH_ORIGIN, PUBKY_CLIENT_ID, STAGING_HOMESERVER } from '../paykit';

describe('Paykit config', () => {
  it('keeps the client id that existing grants are bound to', () => {
    expect(PUBKY_CLIENT_ID).toBe('com.jasonvdb.paykitwdkwallet');
  });

  it('names the homeserver by a z-base-32 public key', () => {
    expect(STAGING_HOMESERVER).toMatch(/^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/);
  });

  it('gives the Dispatch as a bare https origin', () => {
    expect(new URL(DISPATCH_ORIGIN).origin).toBe(DISPATCH_ORIGIN);
    expect(DISPATCH_ORIGIN).toMatch(/^https:/);
  });
});
