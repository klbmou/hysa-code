import type { Attachment } from '../components/Composer.js';

export class AttachmentManager {
  static serialize(attachments: Attachment[]): string {
    if (!attachments || attachments.length === 0) return '';
    
    let xml = '<attachments>\n';
    for (const a of attachments) {
      if (a.kind === 'image') {
        xml += `  <image name="${a.name}" ext="${a.ext}">\n`;
        if (a.textContent) {
          xml += `    [OCR TEXT: ${a.textContent}]\n`;
        } else {
          xml += `    [IMAGE DATA OMITTED]\n`;
        }
        xml += `  </image>\n`;
      } else {
        xml += `  <document name="${a.name}" ext="${a.ext}">\n`;
        if (a.textContent) {
          xml += `    ${a.textContent.trim()}\n`;
        } else {
          xml += `    [CONTENT PENDING OR UNAVAILABLE]\n`;
        }
        xml += `  </document>\n`;
      }
    }
    xml += '</attachments>';
    return xml;
  }
}
