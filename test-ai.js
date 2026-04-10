const fs = require('fs');
const path = require('path');

/**
 * FundMe Groq Model Connectivity Test
 * This script verifies if your Groq key is valid and can communicate with Llama 3 8B.
 */

async function testAI() {
    console.log("🚀 Starting FundMe Groq Connectivity Test...");
    
    // 1. Read API Key
    let apiKey = "";
    try {
        apiKey = fs.readFileSync(path.join(__dirname, 'key.txt'), 'utf-8').trim();
        console.log("✅ Successfully read API Key from key.txt (ends in ... " + apiKey.slice(-5) + ")");
    } catch (err) {
        console.error("❌ ERROR: Could not read key.txt. Please ensure the file exists in the root directory.");
        process.exit(1);
    }

    if (!apiKey) {
        console.error("❌ ERROR: API Key in key.txt is empty.");
        process.exit(1);
    }

    // 2. Prepare Test Request (Groq OpenAI-compatible format)
    const prompt = "Please respond with 'FundMe Groq is Online'. Test context: Connectivity check.";
    const model = "llama-3.1-8b-instant";
    const url = "https://api.groq.com/openai/v1/chat/completions";

    console.log(`📡 Sending request to Groq (Model: ${model})...`);

    try {
        const response = await fetch(url, {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${apiKey}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                model: model,
                messages: [{ role: "user", content: prompt }]
            })
        });

        if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            console.error(`\n❌ API Error (HTTP ${response.status}):`, JSON.stringify(errData, null, 2));
            
            if (response.status === 401) console.log("👉 Suggestion: Your Groq API Key is invalid.");
            if (response.status === 429) console.log("👉 Suggestion: Groq Rate Limitreached.");
            process.exit(1);
        }

        const data = await response.json();
        const aiResponse = data.choices[0].message.content;

        console.log("\n✨ TEST SUCCESSFUL! ✨");
        console.log("Groq Response:", aiResponse.trim());
        console.log("\nYour site is correctly connected to the Groq Llama 3 model.");

    } catch (err) {
        console.error("\n❌ Network Error:", err.message);
        console.log("👉 Suggestion: Check your internet connection or firewall settings.");
        process.exit(1);
    }
}

testAI();
