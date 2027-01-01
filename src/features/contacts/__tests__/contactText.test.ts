import type { Contact, OutgoingPayment, PaykitStatus, SentRequest } from '../../../paykit/service';
import { addContactProblem, linkText, nameOf, pubkyNeededText, removeContactText } from '../contactText';

const BEN = '5fpe1iozempar1row5gyyn51y4i1sir7r7eu9krab1x3i5oen1gy';

describe('pubkyNeededText', () => {
  it('asks for the setup when there is no pubky', () => {
    expect(pubkyNeededText({ state: 'not-set-up' }).action).toBe('Set up Pubky');
    expect(pubkyNeededText({ state: 'failed', failure: 'code-refused' }).action).toBe('Set up Pubky');
  });

  it.each<PaykitStatus>([
    { state: 'working', step: 'signing-in' },
    { state: 'working', step: 'connecting', publicKey: BEN },
    { state: 'signer-elsewhere', publicKey: BEN },
    { state: 'failed', failure: 'unreachable', publicKey: BEN },
  ])('does not ask for it again in %j', (status) => {
    expect(pubkyNeededText(status).action).toBe('Check the connection');
  });
});

describe('addContactProblem', () => {
  it('says why a contact was not added', () => {
    expect(addContactProblem('added')).toBeUndefined();
    expect(addContactProblem('not-a-pubky')).toMatch(/not a pubky/);
    expect(addContactProblem('own-pubky')).toMatch(/your own pubky/);
    expect(addContactProblem('already-a-contact')).toMatch(/already in your contacts/);
  });
});

describe('nameOf', () => {
  it('falls back to the short pubky for someone who is not a contact', () => {
    expect(nameOf([{ pubky: BEN, name: 'Ben', state: 'linked' }], BEN)).toBe('Ben');
    expect(nameOf([], BEN)).toBe('5fpe1iozem…oen1gy');
  });
});

describe('linkText', () => {
  it('says what is missing until the contact is linked', () => {
    expect(linkText('linking')).toBe('Waiting for them to add you');
    expect(linkText('linked')).toBeUndefined();
  });
});

describe('removeContactText', () => {
  const ben: Contact = { pubky: BEN, name: 'Ben', state: 'linked' };
  const money = { asset: 'usdt' as const, amount: 5_000_000n, createdAtMs: 0 };
  const request = (state: SentRequest['state'], payer = BEN): SentRequest => ({ ...money, id: '01', payer, note: '', stopReason: '', state });
  const payment = (state: OutgoingPayment['state'], payee = BEN): OutgoingPayment => ({ ...money, id: '02', payee, requestId: null, state });
  const messageWith = (sentRequests: SentRequest[], outgoingPayments: OutgoingPayment[]) =>
    removeContactText(ben, { sentRequests, outgoingPayments }).message;

  const plain = messageWith([], []);
  const requestWarning = /can still pay your open requests/;
  const paymentWarning = /may still go out/;

  it('names the contact', () => {
    expect(removeContactText(ben, { sentRequests: [], outgoingPayments: [] }).title).toBe('Remove Ben?');
    expect(plain).toMatch(/add them again later\.$/);
  });

  it.each(['sending', 'waiting', 'confirming'] as const)('warns about a request that is %s', (state) => {
    expect(messageWith([request(state)], [])).toMatch(requestWarning);
    expect(messageWith([request(state)], [])).not.toMatch(paymentWarning);
  });

  it.each(['on-its-way', 'unsure'] as const)('warns about a payment that is %s', (state) => {
    expect(messageWith([], [payment(state)])).toMatch(paymentWarning);
    expect(messageWith([], [payment(state)])).not.toMatch(requestWarning);
  });

  it('gives both warnings when both are open', () => {
    const message = messageWith([request('waiting')], [payment('unsure')]);
    expect(message).toMatch(requestWarning);
    expect(message).toMatch(paymentWarning);
  });

  it('adds nothing for what has ended, or is with someone else', () => {
    const ended = (['not-sent', 'paid', 'not-confirmed', 'paid-too-late', 'rejected', 'cancelled'] as const).map((state) => request(state));
    expect(messageWith(ended, [payment('paid'), payment('failed')])).toBe(plain);
    expect(messageWith([request('waiting', 'someone-else')], [payment('on-its-way', 'someone-else')])).toBe(plain);
  });
});
