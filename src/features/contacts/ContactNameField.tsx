// The name of a contact, which stays on this phone.
import { Input } from '../../ui';

export function ContactNameField({ value, onChangeText }: { value: string; onChangeText: (name: string) => void }) {
  return (
    <Input label="Name" value={value} onChangeText={onChangeText} autoCapitalize="words" maxLength={50} returnKeyType="done" testID="contact-name" />
  );
}
