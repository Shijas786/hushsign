import { StrictMode, useState, useSyncExternalStore, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import './base.css';
import { Routing, Verify } from './Records';
import { me } from './core/local';
import { RoomPage } from './RoomPage';
import { Home } from './Home';
import { PrivatePay } from './PrivatePay';
import { Protect } from './Protect';
import { useNet } from './ui';
import mark from './art/mark.svg';

const useHash = () => useSyncExternalStore(
  (f) => { addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); },
  () => location.hash.slice(1) || '/',
);
function App() {
  const path = useHash();
  const secret = path.match(/^\/room\/([\w-]{43})$/)?.[1];
  const { link } = useNet();
  const verify = path.match(/^\/verify(?:\/(0x[\da-fA-F]{64}))?$/);
  const [last, setLast] = useState('');
  const page = secret ? <RoomPage key={secret} secret={secret} />
    : path === '/routing' ? <Routing /> : path === '/pay' ? <PrivatePay /> : path === '/protect' ? <Protect /> : verify ? <Verify initial={verify[1] || ''} key={path} />
    : path.startsWith('/room/') ? <main className="loader"><h1>Incomplete invitation</h1><p>Ask for the full private link, including the room key.</p></main> : <Home />;
  useEffect(() => {
    if (secret) setLast(secret);
    const section = document.getElementById(path);
    if (section) section.scrollIntoView();
    else window.scrollTo(0,0);
  }, [path, secret]);
  return <>
    <header>
      <a className="brand" href="#/"><img src={mark} alt="" width="34" height="34" />Hushsign</a>
      <nav>
        {last && !secret ? <a href={`#/room/${last}`}>Back to room</a> : <a href="#how">How it works</a>}
        <a aria-current={path === '/pay' && 'page'} href="#/pay">Private pay</a>
        <a aria-current={path === '/routing' && 'page'} href="#/routing">Routing report</a>
        <a aria-current={path === '/protect' && 'page'} href="#/protect">What we protect</a>
        <a aria-current={!!verify && 'page'} href="#/verify">Verify payment</a>
      </nav>
      <a href="#/routing" className={`nym ${link}`}><i/>Nym {{off:'standby', connecting:'connecting', ready:'connected', failed:'offline'}[link]}</a>
    </header>
    {page}
    <footer><span>Hushsign &nbsp; / &nbsp; BSC testnet</span><span>Browser keys are for testnet only. Never send real funds.</span></footer>
  </>;
}

me();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
