import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";

import {
  cookieHeaderFromCookies,
  findBrowserExecutable,
  launchSystemBrowser,
} from "../../src/vendors/dtmaas/browser.mjs";

function findInstalledBrowser() {
  try {
    return findBrowserExecutable({
      registeredCommand: process.platform === "win32" ? "" : undefined,
    });
  } catch {
    return null;
  }
}

const browserExecutable = process.env.DTMAAS_BROWSER_TEST === "1" ? findInstalledBrowser() : null;
const skipReason =
  process.env.DTMAAS_BROWSER_TEST !== "1"
    ? "set DTMAAS_BROWSER_TEST=1 to launch a real Chromium window"
    : !browserExecutable
      ? "no installed Chrome / Edge / Chromium / Brave found"
      : false;

test(
  "launchSystemBrowser captures HttpOnly console cookies through CDP and removes its temporary profile",
  { skip: skipReason },
  async () => {
    const server = createServer((req, res) => {
      if (req.url === "/console/apiKey") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "set-cookie": [
            "sid=real-browser-session; HttpOnly; Path=/",
            "theme=dark; Path=/",
          ],
        });
        res.end("<!doctype html><meta charset=utf-8><title>DTMaaS mock login</title><body>signed in</body>");
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    let session = null;
    try {
      session = await launchSystemBrowser({
        consoleBaseURL: base,
        browserPath: browserExecutable,
        launchTimeoutMs: 15_000,
      });
      assert.equal(session.loginUrl, `${base}/console/apiKey`);
      assert.equal(existsSync(session.profileDir), true);
      assert.equal(session.isAlive(), true);

      const deadline = Date.now() + 15_000;
      let header = "";
      while (Date.now() < deadline) {
        const cookies = await session.cookies();
        header = cookieHeaderFromCookies(cookies, base);
        if (header.includes("sid=real-browser-session") && header.includes("theme=dark")) break;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      assert.match(header, /(?:^|; )sid=real-browser-session(?:;|$)/);
      assert.match(header, /(?:^|; )theme=dark(?:;|$)/);

      const profileDir = session.profileDir;
      await session.close();
      assert.equal(session.isAlive(), false);
      assert.equal(existsSync(profileDir), false, "temporary browser profile must be deleted after close");
    } finally {
      try {
        await session?.close();
      } catch {}
      await new Promise((resolve) => server.close(resolve));
    }
  },
);
