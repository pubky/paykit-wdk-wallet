// The phrases are public BIP-39 test vectors. Never use a real one here.
import { normalizeMnemonic, recoveryPhraseProblem } from '../recoveryPhrase';

const VALID_12 = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const VALID_24 = `${'abandon '.repeat(23)}art`;
const WRONG_COUNT = 'A recovery phrase has 12 or 24 words.';
const WRONG_WORDS = 'A word is misspelled or out of order. Check the phrase.';

describe('recoveryPhraseProblem', () => {
  it('accepts valid 12 and 24 word phrases', () => {
    expect(recoveryPhraseProblem(VALID_12)).toBeUndefined();
    expect(recoveryPhraseProblem(VALID_24)).toBeUndefined();
  });

  it('refuses a word that is not in the list, without repeating it', () => {
    expect(recoveryPhraseProblem(VALID_12.replace('sausage', 'sausagge'))).toBe(WRONG_WORDS);
  });

  it('refuses listed words with a wrong checksum', () => {
    expect(recoveryPhraseProblem('abandon '.repeat(12))).toBe(WRONG_WORDS);
    expect(recoveryPhraseProblem('abandon '.repeat(24))).toBe(WRONG_WORDS);
  });

  it('refuses any other number of words, valid BIP-39 lengths included', () => {
    expect(recoveryPhraseProblem('')).toBe(WRONG_COUNT);
    expect(recoveryPhraseProblem(VALID_12.split(' ').slice(1).join(' '))).toBe(WRONG_COUNT);
    expect(recoveryPhraseProblem(`${'abandon '.repeat(17)}agent`)).toBe(WRONG_COUNT);
  });

  it('ignores extra spaces, line breaks and capitals', () => {
    const messy = `  ${VALID_12.toUpperCase().split(' ').join(' \n ')}  `;
    expect(recoveryPhraseProblem(messy)).toBeUndefined();
    expect(normalizeMnemonic(messy)).toBe(VALID_12);
  });
});
