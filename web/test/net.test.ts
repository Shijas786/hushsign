import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { keccak256, parseTransaction } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { GATEWAYS } from '../src/core/gateways';
import vercel from '../vercel.json';

type Message = { op: string; req: string; from: string; calls: { method: string; params: unknown[] }[] };
type Answer = (m: Message) => object | undefined;

/** Stands in for the Nym client. `answer` plays our service, and returning nothing loses the message. */
const nym = vi.hoisted(() => ({
  up: true, failure: 'no gateway', down: [] as string[], dialled: [] as string[], starts: 0, stops: 0, sent: [] as unknown[], answer: (() => undefined) as (m: never) => object | undefined,
}));
vi.mock('@nymproject/sdk-full-fat', () => ({
  createNymMixnetClient: async () => {
    let connected = (_: object) => {};
    let received = (_: object) => {};
    const address = `client-${++nym.starts}`;
    return {
      events: {
        subscribeToConnected: (f: typeof connected) => { connected = f; },
        subscribeToTextMessageReceivedEvent: (f: typeof received) => { received = f; },
      },
      client: {
        start: async ({ preferredGateway }: { preferredGateway: string }) => {
          nym.dialled.push(preferredGateway);
          if (!nym.up || nym.down.includes(preferredGateway)) throw new Error(nym.failure);
          connected({ args: { address } });
        },
        stop: async () => { nym.stops++; },
        send: async ({ payload }: { payload: { message: string } }) => {
          const m = JSON.parse(payload.message);
          nym.sent.push(m);
          const r = await nym.answer(m as never);
          if (r) received({ args: { payload: JSON.stringify({ req: m.req, ...r }) } });
        },
      },
    };
  },
}));

const direct = vi.fn(async (_url: string) => ({ ok: true }));
const sent = () => nym.sent as Message[];
const service = (f: Answer) => { nym.answer = f; };
const load = async () => ({ net: await import('../src/core/net'), chain: await import('../src/core/chain') });

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubEnv('VITE_MAILBOX', 'mailbox');
  vi.stubGlobal('Worker', class { terminate() {} });
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket']) vi.stubGlobal(name, direct);
  direct.mockClear();
  Object.assign(nym, { up: true, failure: 'no gateway', down: [], dialled: [], starts: 0, stops: 0, sent: [], answer: () => undefined });
});
afterEach(() => {
  // Nym's directory is the only host the app may reach directly.
  expect(direct.mock.calls.filter(([url]) => url !== 'https://validator.nymtech.net/api/v1/api-status/health')).toEqual([]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const settle = async <T,>(p: Promise<T>) => {
  let ended = false;
  const done = p.then((value) => ({ value, error: undefined }), (error: Error) => ({ value: undefined, error }))
    .finally(() => { ended = true; });
  while (!ended) {
    await new Promise((r) => setImmediate(r));
    vi.advanceTimersByTime(250);
  }
  vi.advanceTimersByTime(30_000);
  return done;
};

test('without Nym nothing is sent, and the page says it is offline', async () => {
  nym.up = false;
  const { net } = await load();
  const { error } = await settle(net.askChain('Read', [{ method: 'eth_call', params: [] }]));
  expect(error?.message).toBe('Nym did not connect.');
  expect(sent()).toEqual([]);
  expect(net.netState().link).toBe('failed');
});

test('the app connects again once Nym is back', async () => {
  nym.up = false;
  const { net } = await load();
  await settle(net.mailGet('room', 0));
  nym.up = true;
  service(() => ({ items: [] }));
  expect((await settle(net.mailGet('room', 0))).value).toMatchObject({ items: [] });
  expect(net.netState().link).toBe('ready');
});

test('the browser may contact only the listed Nym gateways', () => {
  const csp = vercel.headers[0].headers.find((h) => h.key === 'Content-Security-Policy')!.value;
  const connect = csp.split(';').find((d) => d.trim().startsWith('connect-src'))!.trim().split(' ').slice(1);
  expect(connect).toEqual(["'self'", 'blob:', 'data:', 'https://validator.nymtech.net', ...GATEWAYS.map((g) => `wss://${g.host}:9001`)]);
});

test.each([
  ['unreachable', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['failing', async () => ({ ok: false })],
])('if Nym’s directory is %s, the app says so without trying every gateway', async (_, answer) => {
  nym.up = false;
  direct.mockImplementationOnce(answer);
  const { net } = await load();
  expect((await settle(net.mailGet('room', 0))).error).toBeTruthy();
  expect(nym.dialled).toHaveLength(1);
  expect(net.netState().link).toBe('failed');
});

test('one working gateway is enough', async () => {
  const { net } = await load();
  service(() => ({ items: [] }));
  nym.up = false;
  await settle(net.mailGet('room', 0));
  expect([...nym.dialled].sort()).toEqual(GATEWAYS.map((g) => g.identity).sort());
  nym.up = true;
  nym.down = nym.dialled.slice(0, -1);
  const seen = new Set<string>();
  net.watchNet(() => { const { link, retrying } = net.netState(); seen.add(`${link} ${retrying}`); });
  expect((await settle(net.mailGet('room', 0))).error).toBeUndefined();
  expect(seen).toContain('connecting true');
  expect(net.netState()).toMatchObject({ link: 'ready', retrying: false });
});

test('a withdrawal uses its own Nym address for sending and for reading the receipt', async () => {
  const { net, chain } = await load();
  service((m) => (m.op === 'relay' ? { state: 'done' } : { results: [{ result: '0x1' }], items: [] }));
  await settle(net.mailGet('room', 0));
  const own = net.newLine();
  await settle(net.poolRelay('id', '0xab', own.ask));
  await settle(chain.clientVia(own.ask).getGasPrice());
  await settle(net.mailGet('room', 0));
  expect(sent().map((m) => [m.op, m.from])).toEqual([['get', 'client-1'], ['relay', 'client-2'], ['rpc', 'client-2'], ['get', 'client-1']]);
  own.close();
  await settle(net.mailGet('room', 0));
  expect(nym.stops).toBe(1);
  expect(net.netState().link).toBe('ready');
});

test('receipt timings exclude unrelated requests and keep no call parameters', async () => {
  const { chain } = await load();
  service(m => ({results:m.calls.map(() => ({ result:'0x1' }))}));
  const batches: import('../src/core/chain').ReadBatch[] = [];
  const rpc = chain.receiptReader('Payment and receipt',batches);
  const address = '0x1111111111111111111111111111111111111111';
  const {error} = await settle(Promise.all([
    rpc.getBalance({address}), rpc.getCode({address}), chain.client.getBalance({address}),
  ]));
  expect(error).toBeUndefined();
  expect(sent()).toHaveLength(2);
  expect(batches).toEqual([{ what:'Payment and receipt', count:2, ms:expect.any(Number) }]);
});

test('answers too long for one message are asked for in halves', async () => {
  const { chain } = await load();
  service((m) => m.calls.length > 2 ? { error: 'the answer is too large' } : { results: m.calls.map((c) => ({ result: c.params[0] })) });
  const ids = ['0x1', '0x2', '0x3', '0x4', '0x5'];
  const { value } = await settle(Promise.all(ids.map((id) => chain.request({ method: 'eth_getTransactionReceipt', params: [id] }))));
  expect(value).toEqual(ids);
  service(() => ({ error: 'the answer is too large' }));
  expect((await settle(chain.request({ method: 'eth_getTransactionReceipt', params: ['0x1'] }))).error?.message).toContain('too large');
});

test('only labels an IP comparison as same-echo when both URLs agree', async () => {
  const {net} = await load();
  vi.stubGlobal('location', {origin:'https://hushsign.vercel.app',host:'hushsign.vercel.app'});
  const echo = vi.fn(async () => Response.json({ip:'192.0.2.1'}));
  vi.stubGlobal('fetch', echo);
  service(() => ({ip:'192.0.2.2',echo:'https://hushsign.vercel.app/api/ip'}));
  expect((await settle(net.compareIps())).value).toEqual({you:'192.0.2.1',chain:'192.0.2.2',sameEcho:true});
  expect(echo).toHaveBeenCalledWith('/api/ip',expect.objectContaining({cache:'no-store'}));
  expect(sent().map(m => m.op)).toEqual(['exit']);
  service(() => ({ip:'192.0.2.2',echo:'https://other.example/api/ip'}));
  expect((await settle(net.compareIps())).value?.sameEcho).toBe(false);
  service(() => ({ip:'192.0.2.2'}));
  expect((await settle(net.compareIps())).error?.message).toContain('echo service');
});

test('stopping a scan cancels retries without disconnecting the shared gateway', async () => {
  const { net, chain } = await load();
  const stop = new AbortController();
  service(() => { stop.abort(); return undefined; });
  expect((await settle(net.mailGet('room', 0, stop.signal))).error?.name).toBe('AbortError');
  const next = new AbortController();
  service(() => { next.abort(); return undefined; });
  expect((await settle(chain.readSafe('0x1111111111111111111111111111111111111111', next.signal))).error).toBeTruthy();
  service(() => ({items:[]}));
  expect((await settle(net.mailGet('another', 0))).value?.items).toEqual([]);
  expect(sent().map(m => m.op)).toEqual(['get','rpc','get']);
  expect(nym.stops).toBe(0);
});

test('a lost message is sent again with the same id, so it counts once', async () => {
  let lost = false;
  service(() => (lost ? {} : void (lost = true)));
  const { net } = await load();
  expect((await settle(net.mailPut('room', 'sealed'))).error).toBeUndefined();
  expect(sent()).toHaveLength(2);
  expect(sent()[1]).toEqual(sent()[0]);
});

test('a silent connection is replaced by a new one', async () => {
  service((m) => (m.from === 'client-1' ? undefined : { items: [] }));
  const { net } = await load();
  expect((await settle(net.mailGet('room', 0))).error).toBeUndefined();
  expect(sent().map((m) => m.from)).toEqual(['client-1', 'client-1', 'client-2']);
  expect(nym.stops).toBe(1);
});

test('if the service never answers, the request fails instead of going direct', async () => {
  const { net } = await load();
  const { error } = await settle(net.mailGet('room', 0));
  expect(error?.message).toContain('Nothing was sent another way');
  expect(sent()).toHaveLength(6);
  expect(net.netState().link).toBe('failed');
});

test('retires a stuck Nym send and reconnects without changing the message id', async () => {
  service(m => m.from === 'client-1' ? new Promise(() => {}) : {items:[]});
  const { net } = await load();
  const result = await settle(net.mailGet('room', 0));
  expect(result.value?.items).toEqual([]);
  expect(sent()).toHaveLength(2);
  expect(sent()[1].req).toBe(sent()[0].req);
  expect(net.netState().link).toBe('ready');
});

test('an incomplete chain answer is refused', async () => {
  service(() => ({ results: [] }));
  const { net } = await load();
  const { error } = await settle(net.askChain('Read', [{ method: 'eth_call', params: [] }]));
  expect(error?.message).toContain('incomplete');
});

const me = privateKeyToAccount(generatePrivateKey());
const call = { to: me.address, data: '0x1234' as const };
const no = { error: { code: -32000, message: 'Free gas is not available right now.' } };

/** A small BNB Chain: it confirms whatever was broadcast. */
function bnbChain(free: (method: string) => object, node: (raw: string) => object = (raw) => ({ result: keccak256(raw as `0x${string}`) })) {
  const raws: { via: string; raw: `0x${string}` }[] = [];
  const known = (hash: unknown) => raws.some((r) => keccak256(r.raw) === hash);
  service((m) => ({
    results: m.calls.map(({ method, params }) => {
      if (method.endsWith('sendRawTransaction')) raws.push({ via: method, raw: params[0] as `0x${string}` });
      if (method.startsWith('pm_')) return free(method);
      switch (method) {
        case 'eth_sendRawTransaction': return node(params[0] as string);
        case 'eth_getTransactionCount': return { result: '0x5' };
        case 'eth_gasPrice': return { result: '0x5f5e100' };
        case 'eth_estimateGas': return { result: '0x186a0' };
        case 'eth_getTransactionByHash': return { result: known(params[0]) ? { hash: params[0], type: '0x0', nonce: '0x5', value: '0x0', gas: '0x1', gasPrice: '0x0', blockNumber: null, input: '0x' } : null };
        case 'eth_getTransactionReceipt': return { result: known(params[0]) ? { transactionHash: params[0], status: '0x1', blockNumber: '0x1', logs: [], type: '0x0' } : null };
        default: return { result: null };
      }
    }),
  }));
  return raws;
}
const price = (raw: `0x${string}`) => parseTransaction(raw).gasPrice ?? 0n;

test('MegaFuel pays the gas when it agrees to', async () => {
  const raws = bnbChain((m) => ({ result: m === 'pm_isSponsorable' ? { sponsorable: true } : '0x' }));
  const { chain } = await load();
  expect((await settle(chain.send(me, call))).value?.status).toBe('success');
  expect(raws.map((r) => [r.via, price(r.raw)])).toEqual([['pm_sendRawTransaction', 0n]]);
});

test.each([
  ['is down', () => no],
  ['says no', () => ({ result: { sponsorable: false } })],
])('the signer pays the gas when MegaFuel %s', async (_, free) => {
  const raws = bnbChain(free);
  const { chain } = await load();
  expect((await settle(chain.send(me, call))).value?.status).toBe('success');
  expect(raws.map((r) => [r.via, price(r.raw)])).toEqual([['eth_sendRawTransaction', 100000000n]]);
});

test('emergency exits are paid by the payee, even if sponsorship is available', async () => {
  const raws = bnbChain(() => ({ result: { sponsorable: true } }));
  const { chain } = await load();
  expect((await settle(chain.send(me, call, false))).value?.status).toBe('success');
  expect(sent().flatMap((m) => m.calls).some((c) => c.method.startsWith('pm_'))).toBe(false);
  expect(raws.map((r) => [r.via, price(r.raw)])).toEqual([['eth_sendRawTransaction', 100000000n]]);
});

test('a transaction too large for free gas is paid by the signer', async () => {
  const raws = bnbChain((m) => ({ result: m === 'pm_isSponsorable' ? { sponsorable: true } : '0x' }));
  const { chain } = await load();
  await settle(chain.send(me, { ...call, data: `0x${'11'.repeat(2100)}` }));
  expect(raws.map((r) => [r.via, price(r.raw)])).toEqual([['eth_sendRawTransaction', 100000000n]]);
});

test('a second copy refused by the chain does not hide that the first was paid', async () => {
  bnbChain(() => no, () => ({ error: { code: -32000, message: 'already known' } }));
  const { chain } = await load();
  expect((await settle(chain.send(me, call))).value?.status).toBe('success');
});

test('a refused transaction is reported, not retried', async () => {
  const raws = bnbChain(() => no, () => ({ error: { code: -32000, message: 'insufficient funds' } }));
  raws.push = () => 0;
  const { chain } = await load();
  expect((await settle(chain.send(me, call))).error?.message).toContain('insufficient funds');
  expect(sent().flatMap((m) => m.calls).filter((c) => c.method === 'eth_sendRawTransaction')).toHaveLength(1);
});

test('a page left open across an update says so instead of trying other gateways', async () => {
  const { chain } = await load();
  nym.up = false;
  for (const message of ['Failed to fetch dynamically imported module: /assets/a.js', 'error loading dynamically imported module: /assets/a.js', 'Importing a module script failed.']) {
    nym.starts = 0;
    nym.failure = message;
    expect((await settle(chain.request({ method: 'eth_chainId', params: [] }))).error?.message).toBe(message);
    expect(nym.starts).toBe(1);
  }
});
