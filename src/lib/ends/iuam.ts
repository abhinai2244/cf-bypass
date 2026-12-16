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
            finish(new Error("Timeout: IUAM solve exceeded " + (timeout / 1000) + "s"));
        }, timeout);

        try {
            if (data.proxy?.username && data.proxy?.password) {
                await page.authenticate({
                    username: data.proxy.username,
                    password: data.proxy.password,
                });
            }

            // Monitor responses for cf_clearance cookie
            page.on('response', async (response: any) => {
                try {
                    const url = response.url();
                    if (!url.includes('/cdn-cgi/challenge-platform/')) return;

                    const headers = response.headers();
                    const setCookie = headers['set-cookie'] || '';
                    const match = setCookie.match(/cf_clearance=([^;]+)/);

                    if (match) {
                        const cfClearance = match[1];
                        const reqHeaders = response.request().headers();
                        const userAgent = reqHeaders['user-agent'] || '';
                        const cookies = await page.cookies();
                        const elapsed = ((Date.now() - startTime) / 1000).toFixed(2) + 's';

                        finish(null, {
                            cf_clearance: cfClearance,
                            user_agent: userAgent,
                            cookies,
                            elapsed,
                        });
                    }
                } catch (_) { }
            });

            await page.setRequestInterception(true);
            page.removeAllListeners("request");
            page.on("request", async (request: any) => {
                try {
                    const reqUrl = request.url();
                    const type = request.resourceType();

                    if (type === "image" || type === "stylesheet" || type === "font" || type === "media") {
                        await request.abort();
                    } else if (
                        reqUrl.includes(new URL(data.domain).hostname) ||
                        reqUrl.includes("challenges.cloudflare.com") ||
                        reqUrl.includes("/cdn-cgi/challenge-platform/")
                    ) {
                        await request.continue();
                    } else {
                        await request.abort();
                    }
                } catch (_) { }
            });

            await page.goto(data.domain, { waitUntil: "domcontentloaded" });

            // Wait for clearance — the response listener will resolve the promise
            // If it times out, the timeout handler above will reject
        } catch (e: any) {
            finish(e);
        }
    });
}

export default cloudflare;
