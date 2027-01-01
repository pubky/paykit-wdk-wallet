// "Paste", for the accessory of an Input. An empty clipboard changes nothing.
import * as Clipboard from 'expo-clipboard';
import { Pressable } from 'react-native';

import { Text } from './Text';

export function PasteButton({ onPaste, testID }: { onPaste: (text: string) => void; testID?: string }) {
  const paste = async () => {
    const text = (await Clipboard.getStringAsync()).trim();
    if (text) onPaste(text);
  };
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Paste" onPress={() => void paste()} hitSlop={8} testID={testID}>
      <Text variant="bodyStrong" color="seal">
        Paste
      </Text>
    </Pressable>
  );
}
