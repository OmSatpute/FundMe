const { extractTextFromPDF } = require('../utils/pdf');
const fs = require('fs');
const path = require('path');

async function testPdf() {
  const pdfPath = path.join(__dirname, 'sample.pdf');
  console.log(`🔍 Testing extraction from: ${pdfPath}`);

  if (!fs.existsSync(pdfPath)) {
    console.error(`❌ File not found at ${pdfPath}`);
    return;
  }

  try {
    const buffer = fs.readFileSync(pdfPath);
    console.log(`📦 Buffer loaded: ${buffer.length} bytes`);
    
    const text = await extractTextFromPDF(buffer);
    console.log('\n--- EXTRACTED TEXT ---');
    console.log(text || '(Emply result)');
    console.log('--- END ---\n');
    
    if (text && text.trim().length > 0) {
      console.log(`✅ SUCCESS: Extracted ${text.length} characters.`);
    } else {
      console.log(`⚠️ FAILED: No text extracted. File might be an image or encrypted.`);
    }
  } catch (err) {
    console.error(`❌ Error during test:`, err.message);
  }
}

testPdf();
