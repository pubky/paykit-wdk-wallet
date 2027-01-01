// What went wrong on a screen. Shows nothing without `children`.
import { Text } from './Text';

export function ProblemText({ children, testID }: { children: string | undefined; testID?: string }) {
  return children ? (
    <Text color="alert" accessibilityLiveRegion="polite" testID={testID}>
      {children}
    </Text>
  ) : null;
}
