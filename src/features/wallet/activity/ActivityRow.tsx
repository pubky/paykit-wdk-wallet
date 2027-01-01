// One activity row: what happened in words, the asset and when, and the
// signed amount.
import { AssetAmount, Row, relativeTime } from '../../../ui';
import { ASSETS, type ActivityItem } from '../../../wallet';
import { activityStatusWords, activityTitle } from './activityText';

export function ActivityRow({ item, onPress }: { item: ActivityItem; onPress: () => void }) {
  const when = item.status !== 'pending' && item.timestamp ? relativeTime(item.timestamp) : activityStatusWords(item);
  return (
    <Row
      title={activityTitle(item)}
      subtitle={`${ASSETS[item.asset].displayName}, ${when.charAt(0).toLowerCase()}${when.slice(1)}`}
      testID={`activity-${item.hash.slice(0, 10)}`}
      onPress={onPress}
      trailing={<AssetAmount value={item.direction === 'in' ? item.amount : -item.amount} asset={item.asset} size="small" signed />}
    />
  );
}
