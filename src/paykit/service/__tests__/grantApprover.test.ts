import { GrantError, GrantError_Tags } from '@synonymdev/react-native-paykit';

import { grantApprover } from '../grantApprover';

it('sends no grant for another app', async () => {
  const error = await grantApprover.approveGrant('link', 'client', '/app/:rw').catch((thrown: unknown) => thrown);
  expect(GrantError.instanceOf(error) && error.tag).toBe(GrantError_Tags.NotSent);
});
