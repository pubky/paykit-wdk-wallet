// Shown while a Paykit payment in `asset` is open. It does not block, because
// only another spend may end an open Bitcoin payment.
import { isOpenPayment, usePeople } from '../../paykit/service';
import { Text } from '../../ui';
import type { PayableAsset } from './AssetPicker';

export function OpenPaymentNotice({ asset }: { asset: PayableAsset }) {
  const isOpen = usePeople()?.outgoingPayments.some((payment) => payment.asset === asset && isOpenPayment(payment));
  return isOpen ? (
    <Text variant="secondary" testID="open-payment-notice">
      A payment to a contact is still on its way. Sending now can make it fail.
    </Text>
  ) : null;
}
