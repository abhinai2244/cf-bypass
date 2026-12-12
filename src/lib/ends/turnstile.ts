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

interface TurnstileData {
    domain: string;
    siteKey: string;
    proxy?: {
        username?: string;
        password?: string;
    };
}

async function turnstile({ domain, proxy, siteKey }: TurnstileData, page: any): Promise<string> {
    if (!domain) throw new Error("Missing domain/url parameter");
    if (!siteKey) throw new Error("Missing siteKey/sitekey parameter");

    const timeout = (global as any).timeOut || 60000;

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

            const htmlContent = `<!DOCTYPE html>
<html><head><meta charset="utf-8"></head><body>
<div class="turnstile"></div>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onloadTurnstileCallback" defer></script>
<script>
  window.onloadTurnstileCallback = function () {
    turnstile.render('.turnstile', {
      sitekey: '${siteKey}',
      callback: function (token) {
        window.__cfToken = token;
        var c = document.createElement('input');
        c.type = 'hidden';
        c.name = 'cf-response';
        c.value = token;
        document.body.appendChild(c);
      },
    });
  };
</script>
</body></html>`;

            const domainSlash = domain.endsWith('/') ? domain : domain + '/';
            const domainNoSlash = domain.endsWith('/') ? domain.slice(0, -1) : domain;
            const apiJsBody = getApiJs();

            await page.setRequestInterception(true);
            page.removeAllListeners("request");
            page.on("request", async (request: any) => {
                try {
                    const reqUrl = request.url();
                    const type = request.resourceType();

                    if ((reqUrl === domainNoSlash || reqUrl === domainSlash) && type === "document") {
                        await request.respond({
                            status: 200,
                            contentType: "text/html",
                            body: htmlContent,
                        });
                    } else if (type === "image" || type === "stylesheet" || type === "font" || type === "media") {
                        await request.abort();
                    } else if (reqUrl.includes("challenges.cloudflare.com/reports/")) {
                        await request.abort();
                    } else if (API_JS_PATTERN.test(reqUrl)) {
                        await request.respond({
                            status: 200,
                            contentType: 'application/javascript',
                            body: apiJsBody,
                        });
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
                { timeout, polling: 50 }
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
