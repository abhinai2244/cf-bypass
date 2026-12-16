interface TurnstileData {
    domain: string;
    siteKey: string;
    action?: string;
    cdata?: string;
    proxy?: {
        username?: string;
        password?: string;
    };
}

async function turnstile({ domain, proxy, siteKey, action, cdata }: TurnstileData, page: any): Promise<string> {
    if (!domain) throw new Error("Missing domain/url parameter");
    if (!siteKey) throw new Error("Missing siteKey/sitekey parameter");

    const timeout = Math.min((global as any).timeOut || 30000, 30000);

    return new Promise(async (resolve, reject) => {
        let isResolved = false;

        function finish(err: Error | null, token?: string) {
            if (isResolved) return;
            isResolved = true;
            clearTimeout(cl);
            if (err) reject(err);
            else resolve(token!);
        }

        const cl = setTimeout(() => {
            finish(new Error("Timeout: Turnstile solve exceeded " + (timeout / 1000) + "s"));
        }, timeout);

        try {
            if (proxy?.username && proxy?.password) {
                await page.authenticate({
                    username: proxy.username,
                    password: proxy.password,
                });
            }

            // Build turnstile.render options
            let renderOpts = `sitekey: '${siteKey}',
        callback: function(token) {
          window.__cfToken = token;
        }`;
            if (action) renderOpts += `,\n        action: '${action}'`;
            if (cdata) renderOpts += `,\n        cdata: '${cdata}'`;

            const htmlContent = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Verification</title></head><body>
<div class="turnstile"></div>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onloadTurnstileCallback" defer></script>
<script>
  window.onloadTurnstileCallback = function () {
    turnstile.render('.turnstile', {
        ${renderOpts}
    });
  };
</script>
</body></html>`;

            // Extract hostname for matching (handles redirects, paths, etc.)
            let targetHost: string;
            try {
                targetHost = new URL(domain.startsWith('http') ? domain : 'https://' + domain).hostname;
            } catch {
                targetHost = domain.replace(/^https?:\/\//, '').split('/')[0];
            }
            let fakeServed = false;

            await page.setRequestInterception(true);
            page.removeAllListeners("request");
            page.on("request", async (request: any) => {
                try {
                    const reqUrl = request.url();
                    const type = request.resourceType();

                    if (!fakeServed && type === "document" && reqUrl.includes(targetHost)) {
                        fakeServed = true;
                        await request.respond({
                            status: 200,
                            contentType: "text/html",
                            body: htmlContent,
                        });
                    } else if (type === "image" || type === "stylesheet" || type === "font" || type === "media") {
                        await request.abort();
                    } else if (reqUrl.includes("challenges.cloudflare.com/reports/")) {
                        await request.abort();
                    } else if (
                        reqUrl.includes("challenges.cloudflare.com") ||
                        reqUrl.includes("/cdn-cgi/challenge-platform/")
                    ) {
                        await request.continue();
                    } else {
                        await request.abort();
                    }
                } catch (_) { }
            });

            await page.goto(domain, { waitUntil: "domcontentloaded" });

            const token = await page.waitForFunction(
                () => (window as any).__cfToken || null,
                { timeout, polling: 25 }
            ).then((handle: any) => handle.jsonValue());

            if (!token || token.length < 10) {
                finish(new Error("Failed to extract turnstile token"));
            } else {
                finish(null, token);
            }
        } catch (e: any) {
            finish(e);
        }
    });
}

export default turnstile;
