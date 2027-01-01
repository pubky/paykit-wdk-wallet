// Words for the contact screens. Pure, unit tested.
import type { AddContactResult, Contact, PaykitStatus, PeopleSnapshot } from '../../paykit/service';
import { middleEllipsis } from '../../ui/format';

const REFUSED_TEXT: Record<Exclude<AddContactResult, 'added'>, string> = {
  'not-a-pubky': 'That is not a pubky. Ask them to share theirs again.',
  'own-pubky': 'That is your own pubky. Enter the one of the other person.',
  'already-a-contact': 'This person is already in your contacts.',
};

/** What to show instead of contacts while no Paykit wallet is open. */
export function pubkyNeededText({ state, publicKey }: PaykitStatus): { title: string; action: string } {
  return publicKey || state === 'working'
    ? { title: 'Your contacts show once Pubky is connected.', action: 'Check the connection' }
    : { title: 'Set up Pubky to add contacts.', action: 'Set up Pubky' };
}

/** Why a contact was not added, as a sentence. Undefined when it was. */
export function addContactProblem(result: AddContactResult): string | undefined {
  return result === 'added' ? undefined : REFUSED_TEXT[result];
}

/** The contact's name on this phone, or the short pubky of someone who is not a contact. */
export function nameOf(contacts: Contact[], pubky: string): string {
  return contacts.find((contact) => contact.pubky === pubky)?.name ?? middleEllipsis(pubky);
}

/** What is still missing between the two wallets. Undefined when nothing is. */
export function linkText(state: Contact['state']): string | undefined {
  return state === 'linking' ? 'Waiting for them to add you' : undefined;
}

/** Warns about open requests and payments, because Paykit drops what a removed contact sends. */
export function removeContactText(
  { pubky, name }: Contact,
  { sentRequests, outgoingPayments }: Pick<PeopleSnapshot, 'sentRequests' | 'outgoingPayments'>,
): { title: string; message: string; action: string } {
  const canStillPay = sentRequests.some(
    ({ payer, state }) => payer === pubky && (state === 'sending' || state === 'waiting' || state === 'confirming'),
  );
  const mayStillGoOut = outgoingPayments.some(
    ({ payee, state }) => payee === pubky && (state === 'on-its-way' || state === 'unsure'),
  );
  const sentences = [
    'This wallet forgets their name and stops sharing your USD₮ address with them. You can add them again later.',
    canStillPay && 'They can still pay your open requests, but this wallet will not see it. Cancel those first if you can.',
    mayStillGoOut && 'Your open payment to them may still go out, and your contacts will not show it.',
  ];
  return {
    title: `Remove ${name}?`,
    message: sentences.filter(Boolean).join(' '),
    action: 'Remove',
  };
}
