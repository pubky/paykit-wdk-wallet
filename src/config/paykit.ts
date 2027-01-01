// The Pubky and Paykit services this wallet uses. All of them are staging.

/** Public key of the Pubky staging homeserver. Signing up needs an invite code. */
export const STAGING_HOMESERVER = 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy';

/** Names this app in Pubky grants. Grants are bound to it, so never change it. */
export const PUBKY_CLIENT_ID = 'com.jasonvdb.paykitwdkwallet';

/** The Dispatch server that carries Paykit's messages between wallets. */
export const DISPATCH_ORIGIN = 'https://dispatch.staging.pubky.app';
