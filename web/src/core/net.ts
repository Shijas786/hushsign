import type { Hex } from 'viem';
import { randomHex } from './seal';

export type Call = { at: number; what: string; to: string; route: 'nym' | 'direct'; why: string; ms?: number; ok?: boolean; blocked?: boolean };
export type Link = 'off' | 'connecting' | 'ready' | 'failed';

export const MAILBOX: string = import.meta.env.VITE_MAILBOX ?? '';
const NYM_API = 'https://validator.nymtech.net/api/';

const calls: Call[] = [];
const record = (call: Call) => {
  calls.push(call);
  if (calls.length > 500) calls.shift();
};
const watchers = new Set<() => void>();
let link: Link = 'off';
let snapshot: { calls: Call[]; link: Link } = { calls: [], link };

const changed = () => {
  snapshot = { calls: [...calls], link };
  watchers.forEach((f) => f());
};
export const netState = () => snapshot;
export const watchNet = (f: () => void) => { watchers.add(f); return () => { watchers.delete(f); }; };
const setLink = (v: Link) => { link = v; changed(); };

async function logged<T>(c: Omit<Call, 'at'>, run: () => Promise<T>): Promise<T> {
  const call: Call = { ...c, at: Date.now() };
  record(call);
  changed();
  const t = performance.now();
  try {
    const r = await run();
    call.ok = true;
    return r;
  } catch (e) {
    call.ok = false;
    throw e;
  } finally {
    call.ms = Math.round(performance.now() - t);
    changed();
  }
}

const within = <T,>(p: Promise<T>, ms: number, msg: string, signal?: AbortSignal) => {
  let timer: ReturnType<typeof setTimeout>;
  let cancel: () => void;
  return Promise.race([
    p, new Promise<never>((_, no) => {
      timer = setTimeout(() => no(new Error(msg)), ms);
      cancel = () => no(signal?.reason);
      if (signal?.aborted) cancel();
      else signal?.addEventListener('abort', cancel, {once:true});
    }),
  ]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  });
};

export type RpcResult = { result?: unknown; error?: { code: number; message: string } };
type Reply = { req: string; error?: string; items?: { seq: number; id: string; data: string }[]; more?: boolean; results?: RpcResult[]; ip?: string; echo?: string; state?: string; tx?: Hex | null };
type Mail = { send: (o: object) => Promise<void>; address: string; stop: () => void };
const waiting = new Map<string, (r: Reply) => void>();

/** The SDK starts a worker but offers no way to end it, so keep a handle on the one it creates. */
async function startNym() {
  const { createNymMixnetClient } = await import('@nymproject/sdk-full-fat');
  const Native = globalThis.Worker;
  let worker: Worker | undefined;
  globalThis.Worker = class extends Native {
    constructor(...args: ConstructorParameters<typeof Worker>) {
      super(...args);
      worker = this;
    }
  };
  const starting = (() => {
    try { return createNymMixnetClient(); }
    finally { globalThis.Worker = Native; }
  })();
  const nym = await within(starting, 30_000, 'Nym did not connect.').catch(e => {
    worker?.terminate();
    throw e;
  });
  const stop = () => void within(nym.client.stop(), 3000, 'timeout').catch(() => {}).finally(() => worker?.terminate());
  return { nym, stop };
}

let mail: Promise<Mail> | undefined;
const openMail = () => (mail ??= (async () => {
  setLink('connecting');
  try {
    if (!MAILBOX) throw new Error('No mailbox address is configured.');
    return await logged(
      { what: 'Connect to Nym', to: 'Nym gateway', route: 'direct', why: 'The first hop into Nym has to be direct.' },
      async () => {
        const { nym, stop } = await startNym();
        const address = new Promise<string>((r) =>
          nym.events.subscribeToConnected((e) => { if (e.args.address) r(e.args.address); }));
        nym.events.subscribeToTextMessageReceivedEvent((e) => {
          try {
            const r = JSON.parse(e.args.payload) as Reply;
            waiting.get(r.req)?.(r);
          } catch { /* not for us */ }
        });
        const start = nym.client.start({ clientId: randomHex(8), nymApiUrl: NYM_API, forceTls: true });
        const me = await within(start.then(() => address), 30_000, 'Nym did not connect.').catch((e) => { stop(); throw e; });
        setLink('ready');
        return {
          address: me,
          stop,
          send: (o: object) => nym.client.send({
            payload: { message: JSON.stringify(o), mimeType: 'text/plain' }, recipient: MAILBOX,
          } as never) as Promise<void>,
        };
      },
    );
  } catch (e) {
    setLink('failed');
    mail = undefined;
    throw e;
  }
})());

/** Drops a connection that stopped answering. The next one uses a new client id, so Nym picks a gateway again. The old one stays a while in case an answer is late. */
async function retire(old: Mail) {
  if ((await mail?.catch(() => undefined)) !== old) return;
  mail = undefined;
  setLink('failed');
  setTimeout(old.stop, 20_000);
}

/**
 * The only way out of the app: every message and BNB Chain request is a Nym message to our
 * service. Messages can be lost, so a request is resent until the mailbox answers.
 * Repeats are harmless, and there is no direct fallback.
 */
async function ask(what: string, body: object, signal?: AbortSignal): Promise<Reply> {
  const connect = () => {
    signal?.throwIfAborted();
    return openMail();
  };
  await connect().catch(connect);
  signal?.throwIfAborted();
  return logged({ what, to: 'Hushsign service', route: 'nym', why: '' }, async () => {
    const req = randomHex(8);
    try {
      for (let i = 0; i < 6; i++) {
        const m = await connect().catch(connect);
        signal?.throwIfAborted();
        const got = new Promise<Reply>((r) => waiting.set(req, r));
        try {
          await within(m.send({ ...body, req, from: m.address }), 8_000, 'Nym gateway timed out.', signal);
        } catch {
          signal?.throwIfAborted();
          await retire(m);
          continue;
        }
        const r = await within(got, 8_000, 'timeout', signal).catch(() => null);
        signal?.throwIfAborted();
        if (r?.error) throw new Error(`Hushsign said: ${r.error}`);
        if (r) return r;
        if (i % 2) await retire(m);
      }
      throw new Error('Hushsign did not answer through Nym. Nothing was sent another way.');
    } finally {
      waiting.delete(req);
    }
  });
}

export const mailPut = (room: string, data: string) =>
  ask('Leave a sealed message', { op: 'put', room, id: randomHex(16), data });
export const mailGet = (room: string, after: number, signal?: AbortSignal) =>
  ask('Collect sealed messages', { op: 'get', room, after }, signal);

/** Gives this room's link to our own second signer, for visitors without a teammate. */
export const inviteSigner = (secret: string) => ask('Invite our signer', { op: 'invite', secret });

export async function askChain(what: string, calls: { method: string; params: unknown[] }[], signal?: AbortSignal): Promise<RpcResult[]> {
  const r = await ask(what, { op: 'rpc', calls }, signal);
  if (r.results?.length !== calls.length) throw new Error('BNB Chain sent an incomplete answer.');
  return r.results;
}

/** The pool's public records, the same pages for everyone. */
export const poolGet = (after: number) => ask('Read the private pool', { op: 'pool', after });
export const poolRelay = (id: string, data: string) => ask('Send a private withdrawal', { op: 'relay', id, data });

/** Proving files are part of this website, like its code. They say nothing about a payment. */
export const siteFile = (path: string) => logged(
  { what: 'Load a proving file', to: location.host, route: 'direct', why: 'It is a public file of this website, the same for everyone.' },
  async () => {
    const r = await fetch(path, { signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error('A proving file did not load. Check your connection and try again.');
    return new Uint8Array(await r.arrayBuffer());
  },
);

export async function compareIps() {
  const [you, relay] = await Promise.all([homeIp(), ask('Check the relay’s outbound IP', { op: 'exit' })]);
  if (!you || !relay.ip || !relay.echo) throw new Error('Both addresses and the echo service are required. Please retry.');
  return { you, chain: relay.ip, sameEcho: relay.echo === new URL('/api/ip', location.origin).href };
}

/** The page host already sees this address when the page loads. */
const homeIp = () => logged(
  { what: 'Look up your own IP', to: location.host, route: 'direct', why: 'You asked for it. Only this website sees it.' },
  async () => {
    const r = await fetch('/api/ip', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!r.ok || !r.headers.get('content-type')?.includes('application/json')) throw new Error('IP comparison requires the hosted site’s IP endpoint.');
    return ((await r.json()) as { ip: string }).ip;
  },
);

/** Tries to skip Nym on purpose. Passes only if the browser itself reports blocking the request. */
export async function tryBypass(): Promise<{ blocked: boolean; host: string }> {
  const url = 'https://bsc-testnet-rpc.publicnode.com/';
  const host = new URL(url).host;
  let blocked = false;
  const seen = (e: SecurityPolicyViolationEvent) => { if (e.blockedURI.includes(host)) blocked = true; };
  document.addEventListener('securitypolicyviolation', seen);
  const call: Call = { at: Date.now(), what: 'Bypass test', to: host, route: 'direct', why: 'Deliberate attempt to skip Nym.' };
  record(call);
  await fetch(url, { method: 'POST', body: '{}' }).catch(() => {});
  await new Promise((r) => setTimeout(r, 200));
  document.removeEventListener('securitypolicyviolation', seen);
  call.blocked = blocked;
  call.ok = !blocked;
  changed();
  return { blocked, host };
}

export const connect = () => openMail();
