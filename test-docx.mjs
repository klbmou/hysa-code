import mammoth from 'mammoth';

async function testDocx() {
  // Create a minimal .docx buffer using OOXML
  const xtest = '<w:doc xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Hello World</w:t></w:r></w:p></w:doc>';
  const result = await mammoth.extractRawText({ buffer: Buffer.from(xtest) });
  console.log('DOCX extraction result:', result.value);
  console.log('DOCX ok:', result.ok);
}

testDocx().catch(e => console.error('Error:', e.message));