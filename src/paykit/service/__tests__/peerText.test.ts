import { readNote, readPeerText } from '../peerText';

const bytes = (text: string) => new Uint8Array(new TextEncoder().encode(text)).buffer;

describe('readNote', () => {
  it('reads the note', () => {
    expect(readNote(bytes('{"note":"Lunch 🍜","other":1}'))).toBe('Lunch 🍜');
  });

  it.each([
    ['no metadata', undefined],
    ['no bytes', new ArrayBuffer(0)],
    ['no JSON', bytes('{"note":')],
    ['no UTF-8', new Uint8Array([0xff, 0xfe]).buffer],
    ['null', bytes('null')],
    ['a text', bytes('"note"')],
    ['a list', bytes('["note"]')],
    ['no note', bytes('{}')],
    ['a note that is a number', bytes('{"note":5}')],
    ['a note that is an object', bytes('{"note":{"toString":"x"}}')],
    ['JSON that is very deep', bytes('['.repeat(16_000))],
  ])('is empty for %s', (_name, metadata) => {
    expect(readNote(metadata)).toBe('');
  });
});

describe('readPeerText', () => {
  it('makes one line without control characters', () => {
    expect(readPeerText(' Hi\r\n\tthere\u0000\u007f\u2028you ')).toBe('Hi there you');
  });

  it('removes marks that turn the direction of the text', () => {
    expect(readPeerText('pay \u202eeb\u202c \u2066now\u2069')).toBe('pay  eb   now');
  });

  it('removes half characters and keeps whole ones', () => {
    expect(readPeerText('a\ud83cb🍜')).toBe('a b🍜');
  });

  it('cuts a long text between characters', () => {
    expect(readPeerText('🍜'.repeat(300))).toBe('🍜'.repeat(200));
  });

  it.each([undefined, null, 5, {}, ['a']])('is empty for %p', (value) => {
    expect(readPeerText(value)).toBe('');
  });
});
