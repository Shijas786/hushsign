// Writes docs/ROUTING-REPORT.md from one real run. Needs Chrome (or its path in CHROME), and VITE_MAILBOX in .env.local.
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const SITE = 'https://hushsign.vercel.app';
const SAFE = '0x3C1B23D119F43F0199f78C4c99291768DDD0eC1A';
const TX = '0x206bb622ec2dff6202b65751030355ceb1e78efa1688d6dee5c82328fa0f28d3';
const ROUNDS = 10;

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });

// 1. The live site: every host it contacts, both IP addresses and the bypass test.
const live = await browser.newPage();
const hosts = {};
const seen = (url) => {
  const { protocol, host } = new URL(url);
  if (host && protocol !== 'blob:' && protocol !== 'data:') hosts[host] = (hosts[host] ?? 0) + 1;
};
const context = live.context();
context.on('request', (r) => seen(r.url()));
live.on('websocket', (w) => seen(w.url()));
await live.goto(`${SITE}/#/verify/${TX}`);
await live.click('#check');
await live.waitForSelector('#proof', { timeout: 120_000 });
await live.goto(`${SITE}/#/routing`);
await live.click('#ips');
await live.waitForSelector('#ip-result', { timeout: 60_000 });
const [you, chain] = await live.locator('#ip-result code').allInnerTexts();
const normal = { ...hosts };
await live.click('#bypass');
const bypass = (await live.locator('#bypass-result').innerText()).trim();
const log = await live.locator('#report li').allInnerTexts();
await live.close();

// 2. Speed: the same code and calls, through Nym and directly, from one browser.
const server = await createServer({ server: { port: 4199 } });
await server.listen();
const page = await browser.newPage();
await page.goto('http://localhost:4199/report/');
await page.waitForFunction(() => 'measure' in window);
const samples = await page.evaluate(([safe, tx, n]) => window.measure(safe, tx, n), [SAFE, TX, ROUNDS]);
await browser.close();
await server.close();

const stats = (flow, route) => {
  const ms = samples.filter((s) => s.flow === flow && s.route === route).map((s) => s.ms).sort((a, b) => a - b);
  if (!ms.length) return ['–', '–'];
  const at = (n) => `${(n / 1000).toFixed(2)} s`;
  return [at((ms[(ms.length - 1) >> 1] + ms[ms.length >> 1]) / 2), at(ms.at(-1))];
};
const flows = [...new Set(samples.map((s) => s.flow))];
const date = new Date().toISOString().slice(0, 10);
const hide = (ip) => ip.replace(/[^.:]+$/, 'x');
const purpose = (h) => h === new URL(SITE).host ? 'Loads the page, and tells you your own IP when you ask'
  : h === 'validator.nymtech.net' ? 'Nym’s public directory of gateways' : 'Nym entry gateway. Carries encrypted packets';

writeFileSync('../docs/routing-report.json', `${JSON.stringify({ date, site: SITE, hosts: normal, you: hide(you), chain, bypass, samples }, null, 2)}\n`);
writeFileSync('../docs/ROUTING-REPORT.md', `# Routing report

Written by \`npm run report\` on ${date}. Raw data: [routing-report.json](routing-report.json).

## 1. Every connection the browser opened

One visit to [the live site](${SITE}) that verified a payment and compared IP addresses.

| Host | Requests | Why |
|---|---|---|
${Object.entries(normal).map(([h, n]) => `| \`${h}\` | ${n} | ${purpose(h)} |`).join('\n')}

These three kinds of host see your IP. No BNB Chain node is in the list: those calls travel inside the Nym packets to the Hushsign service, which passes them on.

## 2. Which IP address BNB Chain sees

| | Address |
|---|---|
| This browser | \`${hide(you)}\` |
| Seen by BNB Chain nodes | \`${chain}\` (the Hushsign service) |

The service receives calls from a Nym address, so it does not learn the browser's IP.

## 3. Trying to skip Nym

The page tried to call a BNB Chain node directly. Result: **${bypass}** The site's Content Security Policy allows only the page itself, Nym's directory and WebSocket gateways.

## 4. Speed with and without Nym

${ROUNDS} rounds from one browser, taking turns. Both routes made the same calls. The direct route used one public node, which the service also tries first.

| What | Nym, median | Nym, slowest | Direct, median | Direct, slowest |
|---|---|---|---|---|
${flows.map((f) => `| ${f} | ${stats(f, 'nym').join(' | ')} | ${stats(f, 'direct').join(' | ')} |`).join('\n')}

A sealed message has no direct route to compare: the mailbox can only be reached through Nym.

## Limits

- WebSocket gateways are chosen by Nym, so the policy allows any \`wss:\` host. The list in part 1 shows which ones were used.
- The Hushsign service sees the wallet addresses inside blockchain calls, but not whose IP they came from.
- Nym does not hide what is public on BNB Chain: the Safe, its signers, the amounts and the people paid.
`);
console.log(log.length, 'log lines.', bypass);
