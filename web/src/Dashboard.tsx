import { useEffect, useState } from 'react';
import { ArrowUpRight, FileCheck, KeyRound, Plus, Wallet } from 'lucide-react';
import { exportWallet, savedRooms, walletState, watchWallet, withdrawals } from './core/local';
import { startRoom } from './Home';
import { Backup } from './Backup';
import { Act, Chain, Modal, Problem, scan, short } from './ui';
import './dashboard.css';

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
