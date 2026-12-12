import fs from 'fs';
import path from 'path';

const API_JS_PATTERN = /challenges\.cloudflare\.com\/turnstile\/v0\/[^/]*\/api\.js/;

let cachedApiJs: Buffer | null = null;
function getApiJs(): Buffer {
    if (!cachedApiJs) {
        cachedApiJs = fs.readFileSync(path.join(__dirname, '../js/api.js'));
    }
    return cachedApiJs;
}

interface CloudflareData {
    domain: string;
    proxy?: {
        username?: string;
        password?: string;
    };
}

async function cloudflare(data: CloudflareData, page: any): Promise<any> {

    return new Promise(async (resolve, reject) => {
        if (!data.domain) return reject(new Error("Missing domain/url parameter"));

        const startTime = Date.now();
        let isResolved = false;
        const timeout = (global as any).timeOut || 60000;

        function finish(err: Error | null, result?: any) {
            if (isResolved) return;
            isResolved = true;
            clearTimeout(cl);
            if (err) reject(err);
            else resolve(result);
        }

        const cl = setTimeout(() => {
            finish(new Error("Timeout: IUAM bypass exceeded " + (timeout / 1000) + "s"));
        }, timeout);

        try {
            if (data.proxy?.username && data.proxy?.password) {
                await page.authenticate({
                    username: data.proxy.username,
                    password: data.proxy.password,
                });
            }

            page.removeAllListeners("request");
            page.removeAllListeners("response");
            await page.setRequestInterception(true);

            const apiJsBody = getApiJs();

            page.on("request", async (req: any) => {
                try {
                    const reqUrl = req.url();
                    const type = req.resourceType();

                    if (type === "image" || type === "stylesheet" || type === "font" || type === "media") {
                        await req.abort();
                    } else if (API_JS_PATTERN.test(reqUrl)) {
                        await req.respond({
                            status: 200,
                            contentType: 'application/javascript',
                            body: apiJsBody,
                            headers: { 'Access-Control-Allow-Origin': '*' }
                        });
                    } else if (
                        reqUrl.startsWith(data.domain) ||
                        reqUrl.includes("challenges.cloudflare.com") ||
                        reqUrl.includes("/cdn-cgi/challenge-platform/")
                    ) {
                        await req.continue();
                    } else {
                        await req.abort();
                    }
                } catch (_) { }
            });

            page.on("response", async (res: any) => {
                try {
                    const url = res.url();
                    if (url.includes("/cdn-cgi/challenge-platform/")) {
                        const headers = res.headers();
                        if (headers["set-cookie"]) {
                            const match = headers["set-cookie"].match(/cf_clearance=([^;]+)/);
                            if (match) {
                                const cf_clearance = match[1];
                                const reqHeaders = res.request().headers();
                                const userAgent = reqHeaders["user-agent"];
                                const cookies = await page.cookies(data.domain);
                                const elapsedTime = (Date.now() - startTime) / 1000;

                                finish(null, {
                                    cf_clearance,
                                    user_agent: userAgent,
                                    cookies,
                                    elapsed: elapsedTime.toFixed(2) + 's',
                                });
                            }
                        }
                    }
                } catch (_) { }
            });

            await page.goto(data.domain, { waitUntil: "domcontentloaded" });
        } catch (err: any) {
            finish(err);
        }
    });
}

export default cloudflare;
