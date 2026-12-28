// Writes docs/ROUTING-REPORT.md from one real run. Needs Chrome (or its path in CHROME), and VITE_MAILBOX in .env.local.
import { readFileSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { GATEWAYS } from '../src/core/gateways.ts';

const SITE = 'https://hushsign.vercel.app';
const SAFE = '0x3C1B23D119F43F0199f78C4c99291768DDD0eC1A';
const TX = '0x234a6f594e9f50f259849193ea924bbef829d2b175354d6dfc04dabab5f91864';
const ROUNDS = 10;

const browser = process.env.CHROME_CDP ? await chromium.connectOverCDP(process.env.CHROME_CDP)
  : await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });

// Shut off only the Nym directory. A direct fallback would still have network access.
async function checkOutage() {
  const tab = await browser.newPage({ serviceWorkers: 'block' });
  try {
    let blocked = 0;
    const others = new Set();
    const observe = url => {
      const { host } = new URL(url);
      if (host && host !== new URL(SITE).host && host !== 'validator.nymtech.net') others.add(host);
    };
    tab.context().on('request', request => observe(request.url()));
    tab.on('websocket', socket => observe(socket.url()));
    await tab.context().route('https://validator.nymtech.net/**', route => {
      blocked++;
      return route.abort();
    });
    await tab.addInitScript(() => {
      window.blockedConnections = 0;
      document.addEventListener('securitypolicyviolation', event => {
        if (event.effectiveDirective === 'connect-src') window.blockedConnections++;
      });
    });
    await tab.goto(`${SITE}/#/verify/${TX}`);
    await tab.click('#check');
    await tab.waitForSelector('.nym.failed', { timeout: 135_000 });
    await tab.waitForSelector('.action [role=alert]', { timeout: 135_000 });
    const violations = await tab.evaluate(() => window.blockedConnections);
    const receipts = await tab.locator('#proof').count();
    if (!blocked || others.size || violations || receipts) throw new Error('Cannot confirm fail-closed verification.');
    return { directoryRequestsBlocked: blocked, otherExternalHosts: [...others], violations, receipts };
  } finally {
    await tab.close();
  }
}

// 1. The live site: every host it contacts, both IP addresses and the bypass test.
const live = await browser.newPage();
const hosts = {};
const sockets = new Set();
const seen = (url) => {
  const { protocol, host } = new URL(url);
  if (protocol === 'wss:') sockets.add(host);
  if (host && protocol !== 'blob:' && protocol !== 'data:') hosts[host] = (hosts[host] ?? 0) + 1;
};
const context = live.context();
context.on('request', (r) => seen(r.url()));
live.on('websocket', (w) => seen(w.url()));
await live.goto(`${SITE}/#/verify/${TX}`);
await live.click('#check');
await live.waitForSelector('#proof', { timeout: 120_000 });
const verification = await live.locator('#proof .verification-route li').evaluateAll(rows =>
  rows.map(row => [...row.children].map(child => child.textContent).join(': ')));
if (!verification.length || await live.locator('#proof .signer').count() !== 2 ||
    await live.locator('#proof .payees li').count() !== 2) throw new Error('Missing payroll evidence.');
await live.goto(`${SITE}/#/routing`);
await live.click('#ips');
await live.waitForSelector('#ip-result', { timeout: 60_000 });
const [you, chain] = await live.locator('#ip-result code').allInnerTexts();
if (!isIP(you) || !isIP(chain) || await live.getAttribute('#ip-result','data-same-echo') !== 'true') {
  throw new Error('Need two valid IPs from the same echo service.');
}
const different = you !== chain;
const normal = { ...hosts };
await live.click('#bypass');
const bypass = (await live.locator('#bypass-result').innerText()).trim();
if (!bypass.startsWith('Browser blocked')) throw new Error(bypass);
const unlisted = 'nym-gateway-01.swisscryptonodes.ch:9001';
const gatewayBlocked = await live.evaluate((host) => new Promise((done) => {
  document.addEventListener('securitypolicyviolation', (e) => { if (e.blockedURI.includes(host)) done(true); });
  setTimeout(() => done(false), 3000);
  try { new WebSocket(`wss://${host}`); } catch { /* the policy may also throw */ }
}), unlisted);
if (!gatewayBlocked) throw new Error('The browser allowed an unlisted gateway.');
const log = await live.locator('#report li').allInnerTexts();
await live.close();

// 2. Speed: the same code and calls, through Nym and directly, from one browser.
const server = await createServer({ server: { host: '127.0.0.1', port: 4199 } });
await server.listen();
const page = await browser.newPage();
await page.goto(`${server.resolvedUrls.local[0]}report/`);
await page.waitForFunction(() => 'measure' in window);
let samples, outage;
try {
  [samples, outage] = await Promise.all([
    page.evaluate(([safe, tx, n]) => window.measure(safe, tx, n), [SAFE, TX, ROUNDS]),
    checkOutage(),
  ]);
} finally {
  await page.close();
  await browser.close();
  await server.close();
}

const stats = (flow, route) => {
  const ms = samples.filter((s) => s.flow === flow && s.route === route).map((s) => s.ms).sort((a, b) => a - b);
  if (!ms.length) return ['–', '–'];
  const at = (n) => `${(n / 1000).toFixed(2)} s`;
  return [at((ms[(ms.length - 1) >> 1] + ms[ms.length >> 1]) / 2), at(ms.at(-1))];
};
const flows = [...new Set(samples.map((s) => s.flow))];
const date = new Date().toISOString().slice(0, 10);
const hide = (ip) => isIP(ip) === 4 ? ip.replace(/\d+$/, 'x') : 'IPv6 (redacted)';
const purpose = (h) => h === new URL(SITE).host ? 'Loads the page, and tells you your own IP when you ask'
  : h === 'validator.nymtech.net' ? 'Nym’s public directory of gateways'
  : sockets.has(h) ? 'WebSocket used during Nym verification' : 'Unclassified';
const listed = new Set(GATEWAYS.map((g) => `${g.host}:9001`));
if (!sockets.size || [...sockets].some((h) => !listed.has(h)) || Object.keys(normal).some(h => purpose(h) === 'Unclassified')) throw new Error('Review the observed hosts.');

const echo = `${SITE}/api/ip`;
const evidence = { date, site: SITE, tx: TX, benchmarkSafe: SAFE, verification, hosts: normal, echo, you: hide(you), chain: hide(chain), different, bypass, unlistedGatewayBlocked: unlisted, outage, samples };
writeFileSync('../docs/routing-report.json', `${JSON.stringify(evidence, null, 2)}\n`);
const report = '../docs/ROUTING-REPORT.md';
const privateRun = readFileSync(report, 'utf8').split('## 5. Private payroll over Nym')[1];
if (!privateRun) throw new Error('Missing private payroll evidence.');
writeFileSync(report, `# Routing report

Written by \`npm run report\` on ${date}. Raw data: [routing-report.json](routing-report.json).

## 1. Every connection the browser opened

One visit to [verify a USDT payroll](${SITE}/#/verify/${TX}) and compare IPs. Two signatures, two deposits. Receipt check: ${verification.join('; ')}. The original payment used a direct integration test. These timings measure verification through Nym. For payments and withdrawals sent through Nym, see section 5.

| Host | Requests | Why |
|---|---|---|
${Object.entries(normal).map(([h, n]) => `| \`${h}\` | ${n} | ${purpose(h)} |`).join('\n')}

These hosts see your IP. The table counts requests and WebSocket openings observed by Playwright before the bypass test, not packets. The [browser transport](../web/src/core/net.ts) and [relay](../mailbox/src/relay.rs) handle these flows:

| Flow | Route | Reason |
|---|---|---|
| Room reads, encrypted messages, signer invitations | Nym | The mailbox has no browser HTTP endpoint. The optional automated signer receives its room key. |
| Safe, balances, receipts, registration, transaction submission, sponsorship | Nym | RPC batches and signed transactions go to the mailbox. |
| Pool history, approvals, withdrawal proofs and status | Nym | Common index pages are filtered locally; the relay submits withdrawals. |
| Website, scripts, fonts and proving files | Direct to site | Public assets bootstrap the app and prover. File timing can reveal activity. |
| Directory and gateway connection | Direct to Nym | Required to join the mixnet. Gateway sockets carry encrypted traffic. |
| IP comparison and bypass test | Explicit checks only | One direct IP lookup and one via Nym. The empty direct RPC probe should be blocked. |
| Explorer, faucet and source links | Direct on navigation | External websites, not background requests. |
| Service to BSC nodes, MegaFuel and IP echo | Direct from service | These see service egress. The service can link one visit's queries by Nym return address. Each withdrawal is sent from a new address. |

## 2. Comparing browser and service egress

| | Address |
|---|---|
| Browser → echo | \`${hide(you)}\` |
| Browser → Nym → service → echo | \`${hide(chain)}\` |

The [same endpoint](${echo}) saw **${different ? 'different addresses' : 'the same address'}** before redaction. This compares egress, not an RPC provider's access log. Repeat with **Compare IPs** in [Routing report](${SITE}/#/routing).

## 3. Trying to skip Nym

The page tried to call a BNB Chain node directly. Result: **${bypass}** The site's [connection policy](../web/vercel.json) allows the site, local blob and data URLs, Nym's directory and ${GATEWAYS.length} [listed gateways](../web/src/core/gateways.ts), each with a different operator. The browser also blocked a WebSocket to \`${unlisted}\`, a Nym gateway that is not on the list. If a gateway does not answer, the app tries the next one.

**Failed connection:** In a separate browser context we blocked only the Nym directory (${outage.directoryRequestsBlocked} intercepted requests) and checked the same payroll. The app showed Nym offline and an error instead of a receipt. No other external host or blocked \`connect-src\` attempt appeared. This checks startup failure, not every possible interruption. The [transport tests](../web/test/net.test.ts) also exercise dropped replies and retries.

## 4. Speed with and without Nym

${ROUNDS} rounds after Nym connection, alternating which route runs first. The [local benchmark](../web/report/page.ts) sends the same read-only calls both ways, rejecting RPC errors and missing results. Only this separate benchmark contacts PublicNode directly; the service can use another provider. Times include retries. Run \`npm run report\` in \`web\` with Chrome and a configured mailbox.

| What | Nym, median | Nym, slowest | Direct, median | Direct, slowest |
|---|---|---|---|---|
${flows.map((f) => `| ${f} | ${stats(f, 'nym').join(' | ')} | ${stats(f, 'direct').join(' | ')} |`).join('\n')}

The benchmark uses a separate Safe for balance and contract queries. Message writes use random 400-byte payloads in one fresh room. The mailbox has no direct route to compare.

## 5. Private payroll over Nym${privateRun}`);
console.log(log.length, 'log lines.', bypass);
