// Who a send goes to, separate from how the person chose them.
//
// The Send screen only needs, per asset, the address to pay and a label to
// show once it is sent. AddressRecipientField reports a SendRecipient for a
// pasted or typed address, or undefined while the input is not usable.
import type { AssetId } from '../../../wallet';

export type SendRecipient = {
  /** What success shows in "To": the address. */
  label: string;
  /** Where each asset this recipient accepts should be paid; a missing asset cannot be sent. */
  addresses: Partial<Record<AssetId, string>>;
};

/** Props a recipient field takes. */
export type RecipientFieldProps = {
  /** The asset being sent: the field validates against its chain. */
  asset: AssetId;
  /** Prefill, e.g. from a deep link or a scanned code. */
  initialText?: string;
  onChange: (recipient: SendRecipient | undefined) => void;
};

export function addressRecipient(address: string, asset: AssetId): SendRecipient {
  return { label: address, addresses: { [asset]: address } };
}
