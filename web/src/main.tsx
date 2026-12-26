import { StrictMode, useState, useSyncExternalStore, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { formatEther, type Hex } from 'viem';
import { me } from './core/local';
import { exitIp, homeIp, netState, tryBypass, watchNet } from './core/net';
import { RoomPage } from './RoomPage';
import { Home } from './Home';
import { Act, useNet } from './ui';
import mark from './art/mark.svg';
import './base.css';
import { verifyPayment, type Proof } from './core/verify';


const useHash = () => useSyncExternalStore(
  (f) => { addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); },
  () => location.hash.slice(1) || '/',
);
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
      <h1>Routing report</h1><Report />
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
  const { link } = useNet();
  const page = secret ? <RoomPage key={secret} secret={secret} />
    : path === '/routing' ? <Routing /> : path === '/verify' ? <Verify /> : <Home />;
  useEffect(() => {
    if (!document.getElementById(path)?.scrollIntoView) window.scrollTo(0,0);
    else document.getElementById(path)?.scrollIntoView();
  }, [path]);
  return <>
    <header>
      <a className="brand" href="#/"><img src={mark} alt="" width="34" height="34" />Hushsign</a>
      <nav>
        <a href="#how">How it works</a>
        <a aria-current={path === '/routing' && 'page'} href="#/routing">Routing report</a>
        <a aria-current={path === '/verify' && 'page'} href="#/verify">Verify payment</a>
      </nav>
      <a href="#/routing" className={`nym ${link}`}><i/>Nym {{off:'standby', connecting:'connecting', ready:'connected', failed:'offline'}[link]}</a>
    </header>
    {page}
    <footer><span>Hushsign &nbsp; / &nbsp; BSC testnet</span><span>Browser keys are for testnet only. Never send real funds.</span></footer>
  </>;
}

me();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
