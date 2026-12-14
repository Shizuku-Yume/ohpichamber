import { isAscii, isUtf8 } from 'node:buffer';

type TextEncoding = 'utf-8' | 'windows-1252' | 'unknown';
type DecodedFile = { encoding: TextEncoding; text: string };

const BOM = '\uFEFF';
const WINDOWS_1252 = new TextDecoder('windows-1252');
const SPECIAL_CHARACTERS = WINDOWS_1252.decode(Uint8Array.from({ length: 32 }, (_, index) => index + 0x80));

const AMBIGUOUS_LEGACY_TEXT = /(?:(?=\P{ASCII})\p{L}){3}|\p{L}[£¥¯³¹¿]/u;

const resemblesWindowsText = (bytes: Buffer) => {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return false;
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return false;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return false;
  for (const byte of bytes) {
    if (byte < 0x20 && !(byte >= 9 && byte <= 13) && byte !== 0x1a && byte !== 0x1b) return false;
    if (byte === 0x81 || byte === 0x8d || byte === 0x8f || byte === 0x90 || byte === 0x9d) return false;
  }
  return true;
};

export const decodeFileText = (bytes: Buffer): DecodedFile => {
  if (isUtf8(bytes)) return { encoding: 'utf-8', text: bytes.toString('utf8') };

  if (resemblesWindowsText(bytes)) {
    const text = WINDOWS_1252.decode(bytes);
    if (!AMBIGUOUS_LEGACY_TEXT.test(text)) return { encoding: 'windows-1252', text };
  }
  return { encoding: 'unknown', text: bytes.toString('utf8') };
};

type TextWrite =
  | { kind: 'unchanged' | 'unknown-encoding' | 'encoding-changed' }
  | { kind: 'unencodable'; character: string }
  | { kind: 'write'; bytes: Buffer };

const encodeWindowsText = (text: string): TextWrite => {
  const bytes = Buffer.alloc(text.length);
  let offset = 0;
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) {
      bytes[offset++] = code;
    } else {
      const index = SPECIAL_CHARACTERS.indexOf(character);
      if (index < 0 || code < 0xa0 || code === 0xfffd) return { kind: 'unencodable', character };
      bytes[offset++] = index + 0x80;
    }
  }
  return { kind: 'write', bytes };
};

export const prepareTextWrite = (existing: Buffer | null, content: string, expected?: TextEncoding): TextWrite => {
  const current = existing && decodeFileText(existing);
  // external: https://encoding.spec.whatwg.org/#utf-8-decode Response.text() drops the leading UTF-8 BOM.
  const text = current?.text.startsWith(BOM) && !content.startsWith(BOM) ? BOM + content : content;
  if (current?.text === text) return { kind: 'unchanged' };
  if (current?.encoding === 'unknown' || expected === 'unknown') return { kind: 'unknown-encoding' };
  if (expected && current && expected !== current.encoding && existing && !isAscii(existing)) {
    return { kind: 'encoding-changed' };
  }
  return (expected ?? current?.encoding) === 'windows-1252'
    ? encodeWindowsText(text)
    : { kind: 'write', bytes: Buffer.from(text, 'utf8') };
};
