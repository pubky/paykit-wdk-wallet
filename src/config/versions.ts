// Versions of the WDK and Paykit packages, shown in You > Network details so a developer
// comparing two phones (or a bug report) knows exactly what is running.
//
// Kept by hand because the app bundle does not ship package.json; a unit
// test (src/config/__tests__/versions.test.ts) fails when these drift from
// package.json.

/** WDK packages, pinned exactly in package.json. */
export const WDK_PACKAGES = [
  { name: '@tetherto/wdk', version: '1.0.0-beta.24' },
  { name: '@tetherto/wdk-react-native-core', version: '1.0.0-beta.24' },
  { name: '@tetherto/wdk-wallet-btc', version: '1.0.0-beta.19' },
  { name: '@tetherto/wdk-wallet-evm', version: '1.0.0-beta.29' },
  { name: 'react-native-bare-kit', version: '0.14.5' },
] as const;

/** Paykit and Pubky packages, pinned exactly in package.json. */
export const PAYKIT_PACKAGES = [
  { name: '@synonymdev/react-native-paykit', version: '0.2.0-rc22' },
  { name: '@synonymdev/react-native-pubky', version: '0.16.0' },
] as const;
