const pdfParse = require('pdf-parse');

async function test() {
    try {
        // Use a dummy valid Uint8Array (PDF magic header)
        const dummyBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<Root 1 0 R>>\n%%EOF');
        const uint8 = new Uint8Array(dummyBuffer.buffer, dummyBuffer.byteOffset, dummyBuffer.byteLength);
        
        console.log('Testing PDFParse with dummy data...');
        const parser = new pdfParse.PDFParse(uint8);
        
        // Check if load is needed
        if (parser.load) {
            console.log('Calling load()...');
            await parser.load();
        }

        const result = await parser.getText();
        console.log('getText() result type:', typeof result);
        console.log('getText() result:', result);
        
        if (Array.isArray(result)) {
            console.log('result is an array');
        }
    } catch (e) {
        console.log('Test caught error:', e.message);
    }
}

test();
