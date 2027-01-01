import type { PaykitStatus } from '../../../paykit/service';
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
  it('names the contact', () => {
    expect(removeContactText('Ben').title).toBe('Remove Ben?');
  });
});
