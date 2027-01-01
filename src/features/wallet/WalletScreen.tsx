// Wallet tab: balances (BTC, USD₮, ETH as gas), the three actions, and
// recent activity.
//
// Balances are polled every ~15 s while the app is active (pull to
// refresh). An empty USD₮ balance offers "Get test USD₮" right here, since
// that is the first thing a new demo wallet needs (on builds funded by
// Aave's faucet). Activity rows open Activity detail.
//
// Errors are sentences, never WDK's text: a balance that failed to load
// says so under the balances, and failed history replaces the "No activity
// yet" empty state (with "Try again") or sits above the cached rows.
import { StyleSheet, View } from 'react-native';

import { AAVE_FAUCET_FUNDING } from '../../config/evmChain';
import type { MainTabScreenProps } from '../../navigation/types';
import { ASSET_DOT_SIZE, AssetAmount, AssetDot, Button, Divider, EmptyState, Row, Screen, Text, space } from '../../ui';
import { ASSETS, formatAssetAmount, useActivity, useWalletBalances } from '../../wallet';
import { ActivityRow } from './activity/ActivityRow';
import { GetTestUsdtButton } from './GetTestUsdtButton';

export function WalletScreen({ navigation }: MainTabScreenProps<'Wallet'>) {
  const { balances, isRefreshing, refresh, error } = useWalletBalances();
  const activity = useActivity();

  return (
    <Screen
      scroll
      edges={['top']}
      refreshing={isRefreshing}
      onRefresh={() => {
        void refresh();
        void activity.refresh();
      }}
      testID="wallet-screen"
    >
      <View style={styles.balances}>
        <Row title={ASSETS.btc.displayName} leading={<AssetDot asset="btc" />} trailing={<AssetAmount value={balances.btc} asset="btc" />} testID="balance-btc" />
        <Divider />
        <Row title={ASSETS.usdt.displayName} leading={<AssetDot asset="usdt" />} trailing={<AssetAmount value={balances.usdt} asset="usdt" />} testID="balance-usdt" />
        <Text variant="caption" color="graphite" style={styles.gas} testID="balance-eth">
          gas {balances.eth === undefined ? '—' : formatAssetAmount(balances.eth, 'eth', { withSymbol: true })}
        </Text>
        {/* Only where Aave's faucet funds the build: the button assumes it. */}
        {balances.usdt === 0n && AAVE_FAUCET_FUNDING ? (
          <View style={styles.faucet}>
            <GetTestUsdtButton compact />
          </View>
        ) : null}
        {error ? (
          <Text variant="caption" color="alert" testID="balance-error">
            {error}
          </Text>
        ) : null}
      </View>

      <View style={styles.actions}>
        <Button label="Send" onPress={() => navigation.navigate('Send')} style={styles.action} />
        <Button label="Receive" variant="secondary" onPress={() => navigation.navigate('Receive')} style={styles.action} />
        <Button label="Scan" variant="secondary" onPress={() => navigation.navigate('ScanQr')} style={styles.action} />
      </View>

      <Text variant="heading" style={styles.sectionTitle}>
        Activity
      </Text>
      {activity.error && activity.items.length > 0 ? (
        <Text variant="caption" color="alert" testID="activity-error">
          {activity.error}
        </Text>
      ) : null}
      {activity.items.length === 0 && activity.error && !activity.isLoading ? (
        <EmptyState
          title="Couldn't load activity"
          message={activity.error}
          action={{ label: 'Try again', onPress: () => void activity.refresh() }}
        />
      ) : activity.items.length === 0 ? (
        <EmptyState
          title={activity.isLoading ? 'Loading activity…' : 'No activity yet'}
          message={activity.isLoading ? undefined : 'Receive some test funds to get started.'}
          action={activity.isLoading ? undefined : { label: 'Receive', onPress: () => navigation.navigate('Receive') }}
        />
      ) : (
        activity.items.slice(0, 20).map((item, index) => (
          <View key={item.id}>
            {index > 0 ? <Divider /> : null}
            <ActivityRow item={item} onPress={() => navigation.navigate('ActivityDetail', { activityId: item.id })} />
          </View>
        ))
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  balances: { gap: 0 },
  // Line up with the asset names: dot width plus the Row's gap.
  gas: { marginLeft: ASSET_DOT_SIZE + space.m, marginTop: -space.s },
  faucet: { marginLeft: ASSET_DOT_SIZE + space.m, marginTop: space.m },
  actions: { flexDirection: 'row', gap: space.s, marginTop: space.xl },
  action: { flex: 1, paddingHorizontal: space.s },
  sectionTitle: { marginTop: space.xxl, marginBottom: space.s },
});
