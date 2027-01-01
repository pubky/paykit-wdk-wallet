// One request or payment in a list: what it is, how it stands, and how much.
import type { PaymentAsset } from '../../paykit/service';
import { AssetAmount, Row, formatDateTime } from '../../ui';

export type RequestRowProps = {
  title: string;
  status: string;
  asset: PaymentAsset;
  amount: bigint;
  atMs: number | null;
  onPress?: () => void;
  testID?: string;
};

export function RequestRow({ title, status, asset, amount, atMs, onPress, testID }: RequestRowProps) {
  return (
    <Row
      title={title}
      subtitle={atMs === null ? status : `${status}\n${formatDateTime(atMs)}`}
      // Enough for the longest status: its warning must not be cut off.
      subtitleLines={6}
      trailing={<AssetAmount value={amount} asset={asset} size="small" />}
      onPress={onPress}
      testID={testID}
    />
  );
}
