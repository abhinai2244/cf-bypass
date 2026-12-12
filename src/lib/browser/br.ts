import { Browser, Page } from 'rebrowser-puppeteer-core';
import { createCursor, GhostCursor } from 'ghost-cursor';
import kill from 'tree-kill';

async function checkTurnstile({ page }: { page: Page }): Promise<boolean> {
    return new Promise(async (resolve) => {
        const guard = setTimeout(() => { resolve(false) }, 1000);
        try {
            const coords: any[] = await page.evaluate(() => {
                const results: any[] = [];

                const inputs = document.querySelectorAll('[name="cf-turnstile-response"]');
                if (inputs.length > 0) {
                    for (const el of inputs) {
                        const parent = el.parentElement;
                        if (parent) {
                            const box = parent.getBoundingClientRect();
                            if (box.width > 0 && box.height > 0) {
                                results.push({ x: box.x + 30, y: box.y + box.height / 2 });
                            }
                        }
                    }
                    if (results.length > 0) return results;
                }

                for (const item of document.querySelectorAll('div')) {
                    const rect = item.getBoundingClientRect();
                    if (rect.width > 290 && rect.width <= 310 && !item.querySelector('*')) {
                        results.push({ x: rect.x + 30, y: rect.y + rect.height / 2 });
                    }
                }
                return results;
            });

            for (const c of coords) {
                try { await page.mouse.click(c.x, c.y); } catch { }
            }
            clearTimeout(guard);
            resolve(coords.length > 0);
        } catch {
            clearTimeout(guard);
            resolve(false);
        }
    });
}

interface PageControllerOptions {
    browser: Browser;
    page: Page & { realCursor?: GhostCursor; realClick?: GhostCursor["click"] };
    proxy: any;
    turnstile: boolean;
    xvfbsession: any;
    pid: number;
    plugins: any[];
    killProcess?: boolean;
    chrome?: any;
}

async function pageController({ browser, page, proxy, turnstile, xvfbsession, pid, plugins, killProcess = false, chrome }: PageControllerOptions) {

    let solveStatus = turnstile;

    page.on('close', () => {
        solveStatus = false;
    });

    browser.on('disconnected', async () => {
        solveStatus = false;
        if (killProcess === true) {
            if (xvfbsession) try { xvfbsession.stopSync() } catch { }
            if (chrome) try { chrome.kill() } catch { }
            if (pid) try { kill(pid, 'SIGKILL', () => { }) } catch { }
        }
    });

    async function turnstileSolver() {
        while (solveStatus) {
            await checkTurnstile({ page }).catch(() => { });
            await new Promise(r => setTimeout(r, 150));
        }
    }

    turnstileSolver();

    if (proxy.username && proxy.password) await page.authenticate({ username: proxy.username, password: proxy.password });

    try {
        const cdp = await page.createCDPSession();
        await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    } catch { }

    await page.evaluateOnNewDocument(() => {
        Object.defineProperty(document, 'visibilityState', { get: () => 'visible' });
        Object.defineProperty(document, 'hidden', { get: () => false });
        document.addEventListener('visibilitychange', (e) => { e.stopImmediatePropagation(); }, true);
        window.addEventListener('blur', (e) => { e.stopImmediatePropagation(); }, true);
        window.addEventListener('focus', (e) => { e.stopImmediatePropagation(); }, true);
        Object.defineProperty(document, 'hasFocus', { value: () => true });
    }).catch(() => {});

    if (plugins.length > 0) {
        for (const plugin of plugins) {
            plugin.onPageCreated(page);
        }
    }

    const cursor = createCursor(page);
    page.realCursor = cursor;
    page.realClick = cursor.click;

    return page;
}

export interface PageWithCursor extends Page {
    realClick: GhostCursor["click"];
    realCursor: GhostCursor;
}

export interface ProxyOptions {
    host: string;
    port: number;
    username?: string;
    password?: string;
}

export interface Options {
    args?: string[];
    headless?: boolean | "auto";
    customConfig?: import("chrome-launcher").Options;
    proxy?: ProxyOptions;
    turnstile?: boolean;
    connectOption?: import("rebrowser-puppeteer-core").ConnectOptions;
    disableXvfb?: boolean;
    plugins?: import("puppeteer-extra").PuppeteerExtraPlugin[];
    ignoreAllFlags?: boolean;
}

export interface ConnectResult {
    browser: Browser;
    page: PageWithCursor;
}

const PERF_FLAGS = [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-ipc-flooding-protection",
    "--disable-hang-monitor",
    "--disable-prompt-on-repost",
    "--disable-sync",
    "--disable-translate",
    "--disable-domain-reliability",
    "--disable-client-side-phishing-detection",
    "--metrics-recording-only",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-default-apps",
    "--disable-popup-blocking",
    "--disable-gpu-sandbox",
    "--disable-breakpad",
    "--disable-features=IntensiveWakeUpThrottling,OptimizeBackgroundScheduling",
    "--disable-frame-rate-limit",
];

export async function connect({
    args = [],
    headless = false,
    customConfig = {},
    proxy = {} as ProxyOptions,
    turnstile = false,
    connectOption = {},
    disableXvfb = false,
    plugins = [],
    ignoreAllFlags = false,
}: Options = {}): Promise<ConnectResult> {
    const { launch, Launcher } = await import("chrome-launcher");

    let Xvfb: any;
    if (process.platform === "linux" && disableXvfb === false) {
        try {
            Xvfb = (await import("xvfb")).default;
        } catch { }
    }

    let puppeteer = (await import("rebrowser-puppeteer-core")).default;

    let xvfbsession: any = null;
    if (headless == "auto") headless = false;

    if (process.platform === "linux" && disableXvfb === false) {
        try {
            xvfbsession = new Xvfb({
                silent: true,
                xvfb_args: ["-screen", "0", "1920x1080x24", "-ac"],
            });
            xvfbsession.startSync();
        } catch (err: any) {
            console.log(
                "You are running on a Linux platform but do not have xvfb installed. The browser can be captured. Please install it with the following command\n\nsudo apt-get install xvfb\n\n" +
                err.message
            );
        }
    }

    let chromeFlags: string[];
    if (ignoreAllFlags === true) {
        chromeFlags = [
            ...args,
            ...(headless !== false ? [`--headless=${headless}`] : []),
            ...(proxy && proxy.host && proxy.port
                ? [`--proxy-server=${proxy.host}:${proxy.port}`]
                : []),
        ];
    } else {

        const flags = Launcher.defaultFlags();

        const indexDisableFeatures = flags.findIndex((flag) => flag.startsWith('--disable-features'));
        if (indexDisableFeatures !== -1) {
            flags[indexDisableFeatures] = `${flags[indexDisableFeatures]},AutomationControlled`;
        }

        const indexComponentUpdateFlag = flags.findIndex((flag) => flag.startsWith('--disable-component-update'));
        if (indexComponentUpdateFlag !== -1) {
            flags.splice(indexComponentUpdateFlag, 1);
        }
        chromeFlags = [
            ...flags,
            ...args,
            ...PERF_FLAGS,
            ...(headless !== false ? [`--headless=${headless}`] : []),
            ...(proxy && proxy.host && proxy.port
                ? [`--proxy-server=${proxy.host}:${proxy.port}`]
                : []),
        ];
    }
    const chrome = await launch({
        ignoreDefaultFlags: true,
        chromeFlags,
        ...customConfig,
    });

    if (plugins && plugins.length > 0) {
        const { addExtra } = await import("puppeteer-extra");

        puppeteer = addExtra(puppeteer);

        for (const item of plugins) {
            puppeteer.use(item);
        }
    }

    const browser = await puppeteer.connect({
        browserURL: `http://127.0.0.1:${chrome.port}`,
        ...connectOption,
    });

    let [page] = await browser.pages();

    let pageControllerConfig = {
        browser,
        page,
        proxy,
        turnstile,
        xvfbsession,
        pid: chrome.pid,
        plugins: plugins || [],
    };

    page = await pageController({
        ...pageControllerConfig,
        killProcess: true,
        chrome,
    });

    browser.on("targetcreated", async (target: any) => {
        if (target.type() === "page") {
            let newPage = await target.page();
            pageControllerConfig.page = newPage;
            newPage = await pageController(pageControllerConfig);
        }
    });

    return {
        browser,
        page,
    };
}
