import { GrantError, type GrantApprover } from '@synonymdev/react-native-paykit';

/**
 * Paykit asks this for the homeserver access of other apps that the user
 * approved. This wallet approves no app but itself, so it never sends a grant.
 */
export const grantApprover: GrantApprover = {
  async approveGrant() {
    throw new GrantError.NotSent();
  },
};
