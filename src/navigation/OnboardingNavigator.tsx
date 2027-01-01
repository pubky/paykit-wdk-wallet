// Onboarding: create or restore the wallet. Each screen lives in
// src/features/onboarding.
import { createNativeStackNavigator } from '@react-navigation/native-stack';

import { CreateOrRestoreScreen } from '../features/onboarding/CreateOrRestoreScreen';
import { ReadyScreen } from '../features/onboarding/ReadyScreen';
import { WelcomeScreen } from '../features/onboarding/WelcomeScreen';
import { BackupPhraseScreen } from '../features/onboarding/BackupPhraseScreen';
import { colors } from '../ui';
import type { OnboardingStackParamList } from './types';

const Stack = createNativeStackNavigator<OnboardingStackParamList>();

export function OnboardingNavigator() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }}>
      <Stack.Screen name="Welcome" component={WelcomeScreen} />
      <Stack.Screen name="CreateOrRestore" component={CreateOrRestoreScreen} />
      <Stack.Screen name="Ready" component={ReadyScreen} options={{ gestureEnabled: false }} />
      <Stack.Screen name="BackupPhrase" component={BackupPhraseScreen} />
    </Stack.Navigator>
  );
}
