// Deep links, handy for demo scripts and simulators, which cannot scan:
//   paykitwdk://wallet                       the Wallet tab
//   paykitwdk://you                          the You tab
//   paykitwdk://receive?asset=usdt           Receive, with an asset chosen
//   paykitwdk://send?to=<address>&asset=btc  Send, with the recipient filled in
//   paykitwdk://scan                         Scan a code (paste or a photo on simulators)
//
// Drive the simulators with them:
//   xcrun simctl openurl booted "paykitwdk://receive?asset=usdt"
//   adb shell am start -a android.intent.action.VIEW -d "paykitwdk://receive?asset=usdt"
//
// Links only resolve after onboarding: before that, the routes do not exist.
// A send link only fills in the form: nothing moves until the person
// reviews the fee and taps Send.
import type { LinkingOptions } from '@react-navigation/native';

import type { RootStackParamList } from './types';

export const linking: LinkingOptions<RootStackParamList> = {
  prefixes: ['paykitwdk://'],
  config: {
    screens: {
      Send: 'send',
      Receive: 'receive',
      ScanQr: 'scan',
      Main: {
        screens: {
          Wallet: 'wallet',
          You: 'you',
        },
      },
    },
  },
};
