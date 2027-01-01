import { MethodError } from '@synonymdev/react-native-paykit';

/** Tells Paykit that nothing was sent and nothing will be. `reason` must name no address or amount. */
export function notSubmitted(reason: string): MethodError {
  return new MethodError.NotSubmitted({ reason });
}
