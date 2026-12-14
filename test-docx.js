import mammoth from 'mammoth';

const { Buffer } = require('buffer');

async function testDocx() {
  // Create a minimal .docx buffer (OOXML format - simplified)
  // Actually, let's just test the function can be called
  console.log('mammoth module loaded successfully');
  
  // Test with a simple text buffer
  const xtest = '<w:doc xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Hello World</w:t></w:r></w:p></w:doc>';
  const result = await mammoth.extractRawText({ buffer: Buffer.from(xtest) });
  console.log('DOCX extraction result:', result.value);
}

testDocx().catch(e => console.error('Error:', e.message));