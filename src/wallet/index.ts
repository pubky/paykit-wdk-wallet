// The wallet service: everything the UI needs from WDK, in one import.
//
//   UI -> these hooks/helpers -> @tetherto/wdk-react-native-core -> WDK in a Bare worklet
//
// Hooks must be used inside <WdkAppProvider> (src/App.tsx). Amounts are
// bigint base units everywhere; format them with ./amounts.ts.
export { ASSETS, feeAssetFor, type AssetId, type AssetInfo, type Chain } from './assets';
export {
  formatAssetAmount,
  formatUnits,
  fromPaykitDecimal,
  parseAssetAmount,
  parseBaseUnits,
  parseUnits,
  toPaykitDecimal,
  type ParseResult,
} from './amounts';
export { chainOfAddress, isAddressForChain, isPayableBtcAddress, isEvmAddress } from './addressFormat';
export { addressUrl, transactionUrl } from './explorers';
export { type ActivityItem, type ActivityStatus } from './activity';
export { DEFAULT_FAUCET_MINT_UNITS } from './faucet';

export { normalizeMnemonic, recoveryPhraseProblem } from './recoveryPhrase';
export { useWalletLifecycle, type WalletLifecycle, type WalletStatus } from './useWalletLifecycle';
export { useWalletAddresses, type WalletAddresses } from './useWalletAddresses';
export { useWalletBalances, type WalletBalances } from './useWalletBalances';
export { useSend, type FeeQuote, type SendRequest, type SendResult } from './useSend';
export { useActivity, type WalletActivity } from './useActivity';
export { useUsdtFaucet } from './useUsdtFaucet';
export { addressFromPaymentText, checkRecipientAddress, type RecipientCheck } from './addressFormat';
export { checkAffordable, formatFee, sendErrorMessage, sentFeeLabel, type SendProblem } from './sendChecks';
export { fetchBtcFeeRate, fetchBtcTransactionStatus, type BtcTransactionStatus } from './esplora';
export { MAY_HAVE_BEEN_SENT, sendFailureFor, type SendFailure } from './sendChecks';
export { parseTypedAmount } from './amounts';
export { CONFIRMATION_TIME } from './assets';
export { ELECTRUM_CONNECTION_LOST_LOG, isElectrumConnectionLost, retryIfElectrumDropped } from './electrumRetry';
