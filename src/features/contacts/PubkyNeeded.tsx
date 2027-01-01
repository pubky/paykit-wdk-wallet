// Shown in place of contacts while no Paykit wallet is open.
import { usePaykitStatus } from '../../paykit/service';
import { EmptyState } from '../../ui';
import { pubkyNeededText } from './contactText';

/** `onSetUp` opens the page where the user sets up Pubky, or sees its connection. */
export function PubkyNeeded({ onSetUp }: { onSetUp: () => void }) {
  const { title, action } = pubkyNeededText(usePaykitStatus());
  return <EmptyState title={title} action={{ label: action, onPress: onSetUp }} />;
}
