import { StrictMode, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { formatEther, isAddress, parseEther, type Address, type Hex } from 'viem';
import { me, saveRoom, savedRooms } from './core/local';
import { exitIp, homeIp, netState, tryBypass, watchNet } from './core/net';
import { slipStatus } from './core/room';
import { newSecret } from './core/seal';
import { verifyPayment, type Proof } from './core/verify';
import { useRoom } from './useRoom';

const useHash = () => useSyncExternalStore(
  (f) => { addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); },
  () => location.hash.slice(1) || '/',
);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const scan = (kind: 'tx' | 'address', v: string) => `https://testnet.bscscan.com/${kind}/${v}`;

function Act({ children, run, id }: { children: ReactNode; run: () => Promise<unknown>; id?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      <button id={id} disabled={busy} onClick={async () => {
        setBusy(true);
        setError('');
        try { await run(); } catch (e) { setError((e as Error).message.split('\n')[0]); } finally { setBusy(false); }
      }}>{busy ? 'Working…' : children}</button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function Home() {
  const open = () => {
    const secret = newSecret();
    saveRoom({ secret, name: 'Team wallet', opened: true });
    location.hash = `/room/${secret}`;
  };
  return (
    <main>
      <h1>Approve team payments without showing where you are.</h1>
      <button id="new-room" onClick={open}>Open a signing room</button>
      <ul>{savedRooms().map((r) => <li key={r.secret}><a href={`#/room/${r.secret}`}>{r.name}</a></li>)}</ul>
    </main>
  );
}

function RoomPage({ secret }: { secret: string }) {
  const r = useRoom(secret);
  const [name, setName] = useState('');
  const [need, setNeed] = useState(2);
  const [existing, setExisting] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const opener = r.room.members.find((m) => m.address === r.room.opener);
  const mine = r.room.members.some((m) => m.address === r.account.address);
  if (!r.loaded) return <main><p>Connecting through Nym…</p>{r.problem && <p role="alert">{r.problem}</p>}</main>;
  return (
    <main>
      <h1>Signing room</h1>
      {r.problem && <p role="alert">{r.problem}</p>}
      <p>You: <code id="me">{r.account.address}</code></p>
      {!mine && <form onSubmit={(e) => e.preventDefault()}>
        <input id="name" placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} />
        <Act id="join" run={() => r.join(name || 'Signer')}>Join</Act>
      </form>}
      <h2>Signers</h2>
      <ul id="members">{r.room.members.map((m) => <li key={m.address}>{m.name} {short(m.address)}</li>)}</ul>
      {!r.address && mine && r.room.opener !== r.account.address && <p>{opener?.name ?? 'The person who opened this room'} creates the Safe.</p>}
      {!r.address && mine && r.room.opener === r.account.address && <section>
        <label>Approvals needed <input id="need" type="number" min={1} max={r.room.members.length} value={need} onChange={(e) => setNeed(+e.target.value)} /></label>
        <Act id="create" run={() => {
          if (need < 1 || need > r.room.members.length) throw new Error('Approvals needed must be between 1 and the number of signers.');
          return r.createSafe(need);
        }}>Create the Safe</Act>
        <input id="existing" placeholder="Or an existing Safe address" value={existing} onChange={(e) => setExisting(e.target.value)} />
        <Act id="open" run={async () => { if (!isAddress(existing)) throw new Error('That is not an address.'); await r.openSafe(existing); }}>Open it</Act>
      </section>}
      {r.address && <section>
        <h2>Safe</h2>
        <p><a id="safe" href={scan('address', r.address)}>{r.address}</a></p>
        {r.safe && <p id="rule">{r.safe.threshold} of {r.safe.owners.length} must sign. Balance {formatEther(r.safe.balance)} test BNB.</p>}
        <h2>New payment</h2>
        <input id="to" placeholder="Recipient" value={to} onChange={(e) => setTo(e.target.value)} />
        <input id="amount" placeholder="Amount in BNB" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <input id="note" placeholder="Private note" value={note} onChange={(e) => setNote(e.target.value)} />
        <Act id="propose" run={async () => {
          if (!isAddress(to)) throw new Error('Enter a full recipient address.');
          const v = parseEther(amount);
          if (v <= 0n) throw new Error('Enter an amount above zero.');
          await r.propose(to as Address, v, note);
        }}>Create payment slip</Act>
      </section>}
      {r.safe && r.room.slips.map((s) => {
        const { state, valid, refused } = slipStatus(s, r.safe!, r.room.slips);
        const signed = valid.some((v) => v.by === r.account.address);
        return (
          <article key={s.hash} data-slip data-state={state}>
            <h3>{formatEther(BigInt(s.payment.value))} BNB</h3>
            <p>To <code>{s.payment.to}</code></p>
            <p>{s.note}</p>
            <p>{valid.length} of {r.safe!.threshold} signed</p>
            {['waiting', 'queued'].includes(state) && !signed && <><Act id="sign" run={() => r.sign(s)}>Sign</Act><Act id="refuse" run={() => r.refuse(s)}>Refuse</Act></>}
            {refused.length > 0 && <p>{refused.length} refused</p>}
            {state === 'ready' && <Act id="pay" run={() => r.pay(s)}>Send payment</Act>}
            {s.sent.map((t) => <a key={t} data-tx href={scan('tx', t)}>{t}</a>)}
          </article>
        );
      })}
    </main>
  );
}

function Report() {
  const n = useSyncExternalStore(watchNet, netState);
  return (
    <aside id="report">
      <p>Nym: {n.link}.</p>
      <ol>{n.calls.slice(-30).map((c, i) => <li key={i}>{c.route} {c.what} {c.to} {c.ms ?? '…'} ms {c.blocked ? 'blocked by your browser' : c.ok === false ? 'failed' : ''} {c.why}</li>)}</ol>
    </aside>
  );
}

function Routing() {
  const [ips, setIps] = useState<{ you: string; chain: string }>();
  const [bypass, setBypass] = useState<{ blocked: boolean; host: string }>();
  return (
    <main>
      <h1>Routing report</h1>
      <Act id="ips" run={async () => { const [you, chain] = await Promise.all([homeIp(), exitIp()]); setIps({ you, chain }); }}>Compare IPs</Act>
      {ips && <p id="ip-result">You: {ips.you}. BNB Chain sees: {ips.chain}. {ips.you === ips.chain ? 'These match, so your IP is not hidden.' : 'They differ.'}</p>}
      <Act id="bypass" run={async () => setBypass(await tryBypass())}>Try to skip Nym</Act>
      {bypass && <p id="bypass-result">{bypass.blocked ? `Your browser blocked the direct request to ${bypass.host}.` : 'The direct request was not blocked by the browser policy.'}</p>}
    </main>
  );
}

function Verify() {
  const [tx, setTx] = useState('');
  const [proof, setProof] = useState<Proof>();
  return (
    <main>
      <h1>Verify a payment</h1>
      <input id="tx" placeholder="Transaction hash" value={tx} onChange={(e) => setTx(e.target.value.trim())} />
      <Act id="check" run={async () => {
        setProof(undefined);
        if (!/^0x[0-9a-fA-F]{64}$/.test(tx)) throw new Error('Enter a full transaction hash.');
        setProof(await verifyPayment(tx as Hex));
      }}>Check on BNB Chain</Act>
      {proof && <p id="proof">{formatEther(proof.value)} BNB to {proof.to}. {proof.signers.length} valid signatures, {proof.threshold} of {proof.owners.length} needed. Block {proof.block.toString()}.</p>}
    </main>
  );
}

function App() {
  const path = useHash();
  const secret = path.match(/^\/room\/([\w-]{43})$/)?.[1];
  const page = secret ? <RoomPage key={secret} secret={secret} />
    : path === '/routing' ? <Routing /> : path === '/verify' ? <Verify /> : <Home />;
  return <><nav><a href="#/">Hushsign</a> <a href="#/routing">Routing report</a> <a href="#/verify">Verify</a></nav>{page}<Report /></>;
}

me();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
