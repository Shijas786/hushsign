import { StrictMode, useState, useSyncExternalStore, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import './base.css';
import { Routing, Verify } from './Records';
import { lockWallet, unlocked, walletChanged } from './core/local';
import { WalletGate } from './WalletGate';
import { RoomPage } from './RoomPage';
import { Home, startRoom } from './Home';
import { Dashboard } from './Dashboard';
import { PrivatePay } from './PrivatePay';
import { Protect } from './Protect';
import { Problem, useNet } from './ui';
import mark from './art/mark.svg';

const useHash = () => useSyncExternalStore(
  (f) => { addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); },
  () => location.hash.slice(1) || '/',
);

function lock() {
  lockWallet();
  location.reload();
}

function App() {
  const path = useHash();
  const room = path.match(/^\/room\/([\w-]{43})(?:\/(0x[\da-f]{64}))?$/);
  const secret = room?.[1];
  const { link } = useNet();
  const verify = path.match(/^\/verify(?:\/(0x[\da-fA-F]{64}))?$/);
  const [last, setLast] = useState('');
  const [ready, setReady] = useState(unlocked);
  const [problem, setProblem] = useState('');
  const starting = path === '/start' || path === '/public';
  const dashboard = ['/dashboard', '/withdrawals', '/rooms', 'rooms'].includes(path);
  const needsWallet = secret || path === '/pay' || dashboard || starting;
  const page = needsWallet && !ready ? <WalletGate key={path} payee={path === '/pay'} done={() => {
    if (starting) {
      void startRoom(path === '/public').catch(() => setProblem('Could not save this room. Check browser storage and reload.'))
        .finally(() => setReady(true));
    } else setReady(true);
  }} /> : secret ? <RoomPage key={path} secret={secret} selected={room?.[2]} />
    : dashboard || starting ? <Dashboard activity={path === '/withdrawals'} lock={lock} />
    : path === '/routing' ? <Routing /> : path === '/pay' ? <PrivatePay /> : path === '/protect' ? <Protect /> : verify ? <Verify initial={verify[1] || ''} key={path} />
    : path.startsWith('/room/') ? <main className="loader"><h1>Incomplete invitation</h1><p>Ask for the full private link, including the room key.</p></main> : <Home />;
  useEffect(() => {
    if (secret) setLast(secret);
    const section = document.getElementById(path);
    if (section) section.scrollIntoView();
    else window.scrollTo(0,0);
  }, [path, secret, ready]);
  return <>
    <header>
      <a className="brand" href="#/"><img src={mark} alt="" width="34" height="34" />Hushsign</a>
      <nav>
        <a aria-current={dashboard && 'page'} href="#/dashboard">Dashboard</a>
        <a aria-current={path === '/pay' && 'page'} href="#/pay">Private pay</a>
        <a aria-current={!!verify && 'page'} href="#/verify">Verify payment</a>
        {last && !secret ? <a href={`#/room/${last}`}>Back to room</a> : <a href="#how">How it works</a>}
        <a aria-current={path === '/routing' && 'page'} href="#/routing">Routing report</a>
        <a aria-current={path === '/protect' && 'page'} href="#/protect">What we protect</a>
      </nav>
      <a href="#/routing" className={`nym ${link}`}><i/>Nym {{off:'standby', connecting:'connecting', ready:'connected', failed:'offline'}[link]}</a>
    </header>
    {problem && <Problem message={problem} />}
    {page}
    <footer><span>Hushsign &nbsp; / &nbsp; BSC testnet</span>
      {ready && !dashboard && !starting && <button className="secondary" onClick={lock}>Lock wallet</button>}
      <span>Browser keys are for testnet only. Never send real funds.</span></footer>
  </>;
}

addEventListener('storage', event => { if (walletChanged(event)) lock(); });
addEventListener('pagehide', lockWallet);
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
