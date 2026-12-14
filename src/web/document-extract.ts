import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';

export interface DocumentExtractResult {
  text: string;
  ok: boolean;
  error?: string;
}

const MAX_EXTRACT_LENGTH = 100_000;

/**
 * Decode a base64 data URL (or a raw base64 string) into a Buffer.
 * Supports "data:<mime>;base64,<data>" form and bare base64.
 */
export function base64ToBuffer(dataUrl: string): Buffer | null {
  if (!dataUrl) return null;
  try {
    const commaIdx = dataUrl.indexOf(',');
    let base64 = dataUrl;
    if (commaIdx !== -1) {
      const header = dataUrl.slice(0, commaIdx);
      if (/^data:/i.test(header)) base64 = dataUrl.slice(commaIdx + 1);
    }
    return Buffer.from(base64, 'base64');
  } catch {
    return null;
  }
}

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot >= 0 ? filename.slice(dot + 1).toLowerCase() : '';
}

function trimTruncate(text: string): string {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  return cleaned.length > MAX_EXTRACT_LENGTH
    ? `${cleaned.slice(0, MAX_EXTRACT_LENGTH)}\n\n[Content truncated for length]`
    : cleaned;
}

async function extractDocx(buffer: Buffer): Promise<string> {
  const result = await mammoth.extractRawText({ buffer });
  return result.value || '';
}

async function extractPdf(buffer: Buffer): Promise<string> {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  const result = await parser.getText();
  return typeof result.text === 'string' ? result.text : '';
}

function extractTxt(buffer: Buffer): string {
  // Prefer UTF-8; fall back to latin1 if the bytes aren't valid UTF-8.
  const utf8 = buffer.toString('utf-8');
  if (!utf8.includes('\uFFFD')) return utf8;
  return buffer.toString('latin1');
}

/**
 * Extract plain text from an uploaded document (docx/pdf/txt) given its raw
 * bytes. Returns ok:false with an error message for unsupported or unparseable
 * files so callers can surface a helpful message to the model.
 */
export async function extractDocumentText(
  dataUrl: string,
  filename: string,
): Promise<DocumentExtractResult> {
  const buffer = base64ToBuffer(dataUrl);
  if (!buffer || buffer.length === 0) {
    return { text: '', ok: false, error: 'No file bytes received.' };
  }

  const ext = extensionOf(filename || '');
  try {
    if (ext === 'docx') {
      return { text: trimTruncate(await extractDocx(buffer)), ok: true };
    }
    if (ext === 'pdf') {
      return { text: trimTruncate(await extractPdf(buffer)), ok: true };
    }
    if (ext === 'txt' || ext === 'md' || ext === 'csv' || ext === 'json' || ext === 'log') {
      return { text: trimTruncate(extractTxt(buffer)), ok: true };
    }
    // Unknown extension with text-ish mime: try UTF-8 text.
    return { text: trimTruncate(extractTxt(buffer)), ok: true };
  } catch (err) {
    return {
      text: '',
      ok: false,
      error: `Could not extract text from ${ext || 'file'}: ${(err as Error)?.message || 'unknown error'}`,
    };
  }
}
