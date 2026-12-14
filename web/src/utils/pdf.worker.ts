/// <reference lib="webworker" />
import { extractPdfText } from './pdf-extract.js';

self.onmessage = async (e: MessageEvent) => {
  try {
    const file = e.data as File;
    const result = await extractPdfText(file);
    self.postMessage({ type: 'success', result });
  } catch (error: any) {
    self.postMessage({ type: 'error', error: error.message });
  }
};
