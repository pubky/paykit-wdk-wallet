// Reads the texts that the other person wrote: the note of a request, and the
// reason why they stopped one. They can hold anything, so show only what comes
// out of here, and never log it.

const LONGEST_TEXT = 200;

/** Control characters, line breaks, marks that turn the direction of the text, and halves of characters. */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ud800-\udfff]+/gu;

/** The note in a request's metadata, or '' if there is none. `{"note": "..."}` is this app's own convention. */
export function readNote(metadataJson: ArrayBuffer | undefined): string {
  if (!metadataJson) return '';
  try {
    const metadata = JSON.parse(new TextDecoder().decode(metadataJson)) as { note?: unknown } | null;
    return readPeerText(metadata?.note);
  } catch {
    return '';
  }
}

/** One line of limited length, or '' if `text` is not a text. */
export function readPeerText(text: unknown): string {
  if (typeof text !== 'string') return '';
  const line = text.replace(UNSAFE, ' ').trim();
  // By character, so that no emoji is cut in half.
  return Array.from(line).slice(0, LONGEST_TEXT).join('');
}
