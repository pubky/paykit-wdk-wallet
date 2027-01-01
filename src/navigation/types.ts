// Every route in the app and its parameters, in one place.
//
// Root stack
//   Onboarding (stack)  Welcome -> CreateOrRestore (-> BackupPhrase) -> Ready
//   Main (tabs)         Wallet | Contacts | You
//   Modals              Send, Receive, ScanQr, AddContact, MyPubky, Ask, Pay
//   Pushed cards        ActivityDetail, Contact, Request, PubkySetup
//
// Params carry ids and addresses only, never records: screens read current
// data from the wallet hooks, so a deep link and a tap land on the same,
// fresh data.
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps, NavigatorScreenParams } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

import type { AssetId } from '../wallet/assets';

export type OnboardingStackParamList = {
  Welcome: undefined;
  CreateOrRestore: undefined;
  Ready: undefined;
  /** After "Create a new wallet": write the new phrase down. */
  BackupPhrase: undefined;
};

export type MainTabParamList = {
  Wallet: undefined;
  Contacts: undefined;
  You: undefined;
};

export type RootStackParamList = {
  Onboarding: NavigatorScreenParams<OnboardingStackParamList> | undefined;
  Main: NavigatorScreenParams<MainTabParamList> | undefined;
  /** `to` is an address. */
  Send: { to?: string; asset?: AssetId } | undefined;
  Receive: { asset?: AssetId } | undefined;
  ScanQr: undefined;
  /** `pubky` is bare z-base-32, as everywhere in these params. */
  AddContact: { pubky?: string } | undefined;
  MyPubky: undefined;
  ActivityDetail: { activityId: string };
  Contact: { pubky: string };
  /** Ask this contact for money. */
  Ask: { pubky: string };
  /** `id` is the one in PeopleSnapshot. */
  Request: { id: string; direction: 'sent' | 'received' };
  /** Pay a request that came in, or a contact without one. */
  Pay: { requestId: string } | { pubky: string };
  PubkySetup: undefined;
};

export type RootScreenProps<T extends keyof RootStackParamList> = NativeStackScreenProps<RootStackParamList, T>;

export type OnboardingScreenProps<T extends keyof OnboardingStackParamList> = CompositeScreenProps<
  NativeStackScreenProps<OnboardingStackParamList, T>,
  NativeStackScreenProps<RootStackParamList>
>;

export type MainTabScreenProps<T extends keyof MainTabParamList> = CompositeScreenProps<
  BottomTabScreenProps<MainTabParamList, T>,
  NativeStackScreenProps<RootStackParamList>
>;

// Lets useNavigation() know the route names without a type argument.
declare global {
  namespace ReactNavigation {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface RootParamList extends RootStackParamList {}
  }
}
