import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Feather, FileCheck, KeyRound, Plus, RefreshCw, Wallet } from 'lucide-react';
import { formatEther } from 'viem';
import { exportWallet, me, savedRooms, walletState, watchWallet, withdrawals, type SavedRoom } from './core/local';
import { checkRoom } from './useRoom';
import { startRoom } from './Home';
import { Backup } from './Backup';
import { Act, Chain, Modal, Problem, scan, short } from './ui';
import './dashboard.css';

type Snapshot = { requests: Awaited<ReturnType<typeof checkRoom>>; time: Date } | { failed: true };

function Inbox({rooms}: {rooms: SavedRoom[]}) {
  const [results, setResults] = useState<Record<string, Snapshot>>({});
  const [progress, setProgress] = useState('');
  const scan = useRef<AbortController>(undefined);
  useEffect(() => () => scan.current?.abort(), []);
  const eligible = rooms.filter(room => !room.pending);
  const sync = async () => {
    const owner = me().address;
    const controller = new AbortController();
    scan.current = controller;
    const {signal} = controller;
    setResults({});
    for (const [i, room] of eligible.entries()) {
      setProgress(`Checking ${i + 1} of ${eligible.length} through Nym…`);
      let result: Snapshot;
      try {
        const requests = await checkRoom(room.secret, room.safe, owner, signal);
        result = {requests, time: new Date()};
      } catch { result = {failed: true}; }
      if (signal.aborted) return;
      setResults(prev => ({...prev, [room.secret]: result}));
    }
    setProgress('');
  };
  const checked = Object.values(results).filter(r => 'time' in r);
  const latest = checked.at(-1)?.time;
  const failed = eligible.filter(r => results[r.secret] && 'failed' in results[r.secret]);
  const requests = eligible.flatMap(room => {
    const result = results[room.secret];
    return result && 'requests' in result ? result.requests.map(request => ({...request, room, time: result.time})) : [];
  });
  const clock = (t: Date) => t.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
  return <section className="inbox">
    <div className="row spread">
      <h2><Feather />Needs your signature</h2>
      {!!eligible.length && (progress
        ? <button className="secondary" onClick={() => { scan.current?.abort(); setProgress(''); }}>Stop</button>
        : <button className="secondary" onClick={sync}><RefreshCw />{latest ? 'Refresh' : 'Check rooms'}</button>)}
    </div>
    <p role="status">{progress || (latest
      ? `Last sync ${clock(latest)} · ${checked.length} of ${eligible.length} rooms checked.${requests.length ? '' : ' No signatures needed in checked rooms.'}`
      : eligible.length ? 'Check saved rooms through Nym. The mailbox can see when rooms are checked together.' : 'Finish the room updates below before checking approvals.')}</p>
    {requests.map(item =>
      <a className="request" key={item.room.secret + item.hash} href={`#/room/${item.room.secret}/${item.hash}`}>
        <span><small>{item.room.name} · Nº {item.nonce}</small>
          <strong>{formatEther(BigInt(item.value))} {item.currency}</strong></span>
        <span><b>{item.signed} of {item.threshold} signed</b><small>Checked {clock(item.time)}</small></span>
        <ArrowUpRight aria-label="Review slip" />
      </a>)}
    {failed.map(room => <a key={room.secret} className="sync-issue" href={`#/room/${room.secret}`}>Couldn’t check {room.name}. Open room ↗</a>)}
    {eligible.length < rooms.length && eligible.length > 0 && <p>Rooms needing an update are excluded.</p>}
  </section>;
}

export function Dashboard({activity, lock}: {activity: boolean; lock: () => void}) {
  const [backup, setBackup] = useState(false);
  const [problem, setProblem] = useState('');
  const [items, setItems] = useState(() => ({rooms: savedRooms(), receipts: withdrawals()}));
  useEffect(() => {
    let live = true;
    const refresh = () => void exportWallet().then(wallet => {
      if (live) setItems({rooms: wallet.rooms, receipts: wallet.withdrawals ?? []});
    }).catch(() => { if (live) setProblem('Could not refresh this wallet. Lock it and unlock again.'); });
    refresh();
    const unsubscribe = watchWallet(refresh);
    addEventListener('storage', refresh);
    addEventListener('focus', refresh);
    return () => {
      live = false;
      unsubscribe();
      removeEventListener('storage', refresh);
      removeEventListener('focus', refresh);
    };
  }, [activity]);
  const {rooms, receipts} = items;
  return <main className="records dashboard">
    <div className="page-title">
      <div><Chain /><h1>Dashboard</h1></div>
      <Act local busy="Saving room…" run={() => startRoom(false)}><Plus />New signing room</Act>
    </div>
    {problem && <Problem message={problem}/>}
    <div className="workspace">
      <section className="paper">
        <div className="row desk-tabs">
          <a aria-current={!activity && 'page'} href="#/dashboard">Rooms <small>{rooms.length}</small></a>
          <a aria-current={activity && 'page'} href="#/withdrawals">Withdrawals <small>{receipts.length}</small></a>
        </div>
        {activity ? <>
          {!receipts.length && <h2>No saved receipts</h2>}
          {receipts.map(({tx, kind}) => <a className="desk-entry" key={tx} href={scan('tx', tx)} target="_blank" rel="noreferrer">
            <span><b>{kind}</b><code>{short(tx)} · BscScan</code></span><ArrowUpRight />
          </a>)}
          <p>Links saved by this wallet after confirmation, including restored backups. For unspent notes, open <a href="#/pay">Private pay</a>.</p>
        </> : <>
          {!!rooms.length && <Inbox rooms={rooms} key={JSON.stringify(rooms.map(r => [r.secret,r.safe,!!r.pending]))}/>}
          {!rooms.length && <><h2>Your first signing room</h2>
            <p>Create a room to set up a Safe or open an existing one. Joining a team? Open their private invitation link.</p></>}
          {rooms.map((room, i) => <a className="desk-entry" key={room.secret} href={`#/room/${room.secret}`}>
            <span><b>{room.name === 'Signing room' ? `Signing room ${rooms.length - i}` : room.name || `Room ${i + 1}`}</b>
              <small>{room.pending ? 'Room update needed' : room.trial ? 'Automated signer' : room.opened ? 'Started by you' : 'Invitation'}</small></span>
            <ArrowUpRight />
          </a>)}
          <p>Open a room to see pending approvals and payment history. The mailbox keeps up to 500 messages per room and can clear rooms after 30 days without new messages. Your Safe stays on chain.</p>
        </>}
      </section>
      <aside>
        <section className="paper">
          <div className="row eyebrow"><KeyRound size={17}/>{walletState() === 'passkey' ? 'Passkey' : 'Password'} · Unlocked</div>
          <h2>Your wallet</h2>
          <p>Keep a backup before clearing this browser or changing devices.</p>
          <button className="secondary" onClick={() => setBackup(true)}>Back up or restore</button>
          <button className="secondary" onClick={lock}>Lock wallet</button>
        </section>
        <a className="desk-entry" href="#/pay"><Wallet />Get paid privately<ArrowUpRight /></a>
        <a className="desk-entry" href="#/verify"><FileCheck />Verify payment<ArrowUpRight /></a>
      </aside>
    </div>
    {backup && <Modal title="Wallet backup" close={() => setBackup(false)}><Backup /></Modal>}
  </main>;
}
