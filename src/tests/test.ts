const API_URL = `http://localhost:8742/cloudflare`;

const startTest = async () => {
    try {
        const answer = prompt("Which mode do you want to test? (1: turnstile, 2: iuam): ");
        const isTurnstile = answer?.trim() === '1';
        const mode = isTurnstile ? 'turnstile' : 'iuam';

        console.log(`\n🧪 Testing ${API_URL} in ${mode} mode...\n`);

        const body = isTurnstile ? {
            mode: 'turnstile',
            url: 'https://turnstile-test.vercel.app/',
            sitekey: '0x4AAAAAAAA1WzHSsbGWTH88'
        } : {
            mode: 'iuam',
            url: 'https://challenge-endpoint.lusostreams.com/js-challenge'
        };

        console.log('📤 Payload:', JSON.stringify(body, null, 2));

        const startTime = Date.now();
        const response = await fetch(API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });

        const data = await response.json();
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);

        console.log('📊 Status:', response.status);
        console.log('📥 Response:', JSON.stringify(data, null, 2));
        console.log(`⏱️  Total time: ${elapsed}s`);

        if (response.status === 200 && (data?.cf_clearance || data?.token)) {
            console.log("\n✅ Test Passed");
        } else {
            throw new Error("❌ Test Failed");
        }
    } catch (error) {
        console.error(error);
        process.exit(1);
    }
};

startTest();
