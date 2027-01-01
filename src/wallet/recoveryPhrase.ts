// Checks a typed or pasted recovery phrase in the app, before anything acts
// on it. WDK's own app-side check only counts the words; its worklet checks
// the rest, but by then a restore has already deleted the old wallet.
//
// No native imports; unit tested. Never log or put the phrase, or a word of
// it, in an error.
import { validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

/** Normalize how people paste phrases: lowercase, single spaces. */
export function normalizeMnemonic(text: string): string {
  return text.trim().toLowerCase().split(/\s+/).join(' ');
}

/** What is wrong with `text` as a recovery phrase, in words for the screen; undefined if it is valid. */
export function recoveryPhraseProblem(text: string): string | undefined {
  const phrase = normalizeMnemonic(text);
  // BIP-39 also allows 15, 18 and 21 words; WDK does not.
  const count = phrase.split(' ').length;
  if (count !== 12 && count !== 24) return 'A recovery phrase has 12 or 24 words.';
  if (!validateMnemonic(phrase, wordlist)) return 'A word is misspelled or out of order. Check the phrase.';
  return undefined;
}
