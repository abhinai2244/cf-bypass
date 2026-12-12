import express, { Request, Response } from 'express';
import turnstile from './lib/ends/turnstile';
import iuam from './lib/ends/iuam';
import { connect } from "./lib/browser/br";

const app = express();
const port = Number(process.env.PORT) || 8742;
const authToken = process.env.AUTH_TOKEN || process.env.authToken || null;

const MAX_BROWSER_LIMIT = Number(process.env.BROWSER_LIMIT || process.env.browserLimit) || 20;
(global as any).browserLimit = MAX_BROWSER_LIMIT;
(global as any).timeOut = Number(process.env.TIMEOUT || process.env.timeOut) || 60000;

const POOL_SIZE = Number(process.env.PAGE_POOL_SIZE) || 3;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

let browser: any = null;
const pagePool: any[] = [];

async function initBrowser() {
    if (browser) return browser;

    try {
        const isWindows = process.platform === "win32";
        const { browser: connectedBrowser } = await connect({
            headless: false,
            turnstile: true,
            connectOption: { defaultViewport: null },
            disableXvfb: isWindows,
        });

        browser = connectedBrowser;

        browser.on('disconnected', () => {
            console.log('Browser disconnected, will reconnect on next request');
            browser = null;
            pagePool.length = 0;
        });

        return browser;
    } catch (error) {
        console.error('Failed to initialize browser:', error);
        throw error;
    }
}

async function createFreshPage() {
    if (!browser || !browser.isConnected()) {
        browser = null;
        pagePool.length = 0;
        await initBrowser();
    }
    if (!browser) throw new Error("Browser not available");
    return await browser.newPage();
}

async function warmPage() {
    try {
        return await createFreshPage();
    } catch {
        return null;
    }
}

async function fillPool() {
    while (pagePool.length < POOL_SIZE) {
        const page = await warmPage();
        if (page) pagePool.push(page);
        else break;
    }
}

async function getPage() {
    let page = null;
    while (pagePool.length > 0) {
        const candidate = pagePool.shift();
        try {
            if (!candidate.isClosed()) {
                page = candidate;
                break;
            }
        } catch { }
    }

    if (!page) {
        page = await createFreshPage();
    }

    fillPool().catch(() => {});

    return page;
}

function normalizePayload(data: any) {
    return {
        ...data,
        domain: data.domain || data.url,
        siteKey: data.siteKey || data.sitekey,
    };
}

app.get('/', (_req: Request, res: Response) => {
    res.json({
        status: 'running',
        version: '2.0',
        endpoints: {
            solve: 'POST /cloudflare',
        },
        docs: 'https://cantarellasolver.me',
    });
});

app.post('/cloudflare', async (req: Request, res: Response): Promise<any> => {
    const startTime = Date.now();
    const data = normalizePayload(req.body);

    if (!data || typeof data.mode !== 'string') {
        return res.status(400).json({ code: 400, message: 'Bad Request: missing or invalid "mode" (use "turnstile" or "iuam")', url: 'https://cantarellasolver.me' });
    }

    if (!data.domain) {
        return res.status(400).json({ code: 400, message: 'Bad Request: missing "url" or "domain"', url: 'https://cantarellasolver.me' });
    }

    if (data.mode === 'turnstile' && !data.siteKey) {
        return res.status(400).json({ code: 400, message: 'Bad Request: missing "sitekey" for turnstile mode', url: 'https://cantarellasolver.me' });
    }

    if (authToken && data.authToken !== authToken) {
        return res.status(401).json({ code: 401, message: 'Unauthorized', url: 'https://cantarellasolver.me' });
    }

    if ((global as any).browserLimit <= 0) {
        return res.status(429).json({ code: 429, message: 'Too Many Requests: browser limit reached, try again shortly', url: 'https://cantarellasolver.me' });
    }

    (global as any).browserLimit--;
    let result: any;
    let page;

    try {
        page = await getPage();

        switch (data.mode) {
            case "turnstile":
                result = await turnstile(data as any, page)
                    .then(token => ({ code: 200, token, url: 'https://cantarellasolver.me' }))
                    .catch(err => ({ code: 500, message: err.message, url: 'https://cantarellasolver.me' }));
                break;

            case "iuam":
                result = await iuam(data as any, page)
                    .then(r => ({ code: 200, ...r, url: 'https://cantarellasolver.me' }))
                    .catch(err => ({ code: 500, message: err.message, url: 'https://cantarellasolver.me' }));
                break;

            default:
                result = { code: 400, message: `Invalid mode "${data.mode}". Use "turnstile" or "iuam".`, url: 'https://cantarellasolver.me' };
        }
    } catch (err: any) {
        result = { code: 500, message: err.message, url: 'https://cantarellasolver.me' };
    } finally {
        if (page) {
            try { await page.close(); } catch { }
        }
        (global as any).browserLimit++;
    }

    if (!result.elapsed) {
        result.elapsed = ((Date.now() - startTime) / 1000).toFixed(2) + 's';
    }
    res.status(result.code ?? 200).json(result);
});

app.use((_req: Request, res: Response) => {
    res.status(404).json({ code: 404, message: 'Not Found. Use POST /cloudflare', url: 'https://cantarellasolver.me' });
});

if (process.env.NODE_ENV !== 'development') {
    const server = app.listen(port, async () => {
        console.log(`\n🚀 CANTARELLA Solver running on http://localhost:${port}`);
        console.log(`📡 Endpoint: POST http://localhost:${port}/cloudflare`);
        console.log(`🔗 API Keys & Docs: https://cantarellasolver.me\n`);

        try {
            await initBrowser();
            console.log('✅ Browser initialized');
            await fillPool();
            console.log(`♻️  Page pool warmed (${pagePool.length} pages ready)`);
        } catch (err) {
            console.error('⚠️  Initial browser launch failed (will retry on first request):', err);
        }
    });
    try {
        server.timeout = (global as any).timeOut;
    } catch { }
}

export default app;
