// Reads the amounts that Paykit gives.
import type { Amount } from '@synonymdev/react-native-paykit';

import { fromPaykitDecimal } from '../../wallet/amounts';
import type { PaymentAsset } from './peopleTypes';

/** Undefined for an asset that this wallet does not have. */
export function readAmount({ asset, value }: Amount): { asset: PaymentAsset; amount: bigint } | undefined {
  if (asset !== 'btc' && asset !== 'usdt') return undefined;
  const parsed = fromPaykitDecimal(value, asset);
  return parsed.ok ? { asset, amount: parsed.value } : undefined;
}
