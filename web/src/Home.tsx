import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, Feather, Mail, RotateCcw, Stamp } from 'lucide-react';
import { savedRooms, saveRoom } from './core/local';
import { newSecret } from './core/seal';
import { Backup } from './Backup';
import { Chain, Modal, short } from './ui';
import mark from './art/mark.svg';
import wax from './art/wax.webp';
import pen from './art/pen.svg';
import './home.css';

function Letter() {
  return <div className="still-life" aria-hidden="true">
    <div className="envelope">
      <div className="pocket" />
      <div className="cheque">
        <div className="print">
          <div className="row"><img src={mark} alt="" />Hushsign <span className="serial">Nº _____</span></div>
          <div className="rule" />
          <div className="paper-title">Payment slip</div>
          <div className="row field">Pay to <i /></div>
          <div className="row field">Amount <i /> BNB</div>
          <div className="row autographs"><span>×</span><span>×</span></div>
          <div className="row legends"><span>Signature</span><span>Signature</span></div>
        </div>
      </div>
      <div className="fold" />
      <div className="engraving" />
      <img className="wax" src={wax} alt="" />
    </div>
    <img className="pen" src={pen} alt="" />
  </div>;
}

const steps = [
  { icon: Mail, title: 'Invite your signers', body: 'Share a private room link. Create a Safe together or open one you already own.' },
  { icon: Feather, title: 'Sign the slip', body: 'Check the amount and recipient. Each approval is signed here and sent through Nym.' },
  { icon: Stamp, title: 'Send the payment', body: 'Once enough people sign, send it through Nym. The slip is stamped when the chain confirms.' },
];

const payroll = {
  safe: '0x9882bf0f13e9cd79b2c31c3c19c14436d16b2c41',
  tx: '0xcc80bb9087da302514772086ba5f586bb6eed654ca53a527f39b798891e92069',
  recipients: [
    ['Priya', '0xe9ab80e8fb4e403d40eff0b12604c906af15037b', '0.000001'],
    ['Marco', '0xc715b9ccabf7bea961e5938dedbeb285d76df341', '0.000002'],
    ['Lena', '0xf5adce2a3f5c39e43c10b3e7b598a32865fefaf3', '0.000003'],
  ],
};

function PayrollPreview() {
  const lines = useRef<HTMLDivElement>(null);
  const [run, setRun] = useState(0);
  const [step, setStep] = useState(0);
  const replay = () => { setStep(0); setRun((n) => n + 1); };

  useEffect(() => {
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const finish = () => { if (motion.matches) setStep(3); };
    finish();
    motion.addEventListener('change', finish);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        if (!motion.matches) setRun((n) => n || 1);
      }
    }, {threshold: .65});
    observer.observe(lines.current!);
    return () => { observer.disconnect(); motion.removeEventListener('change', finish); };
  }, []);

  useEffect(() => {
    if (!run || step === 3) return;
    const timer = setTimeout(() => setStep(step + 1), step ? 1450 : 300);
    return () => clearTimeout(timer);
  }, [run, step]);

  return <section className="band payout" aria-labelledby="payroll-title">
    <div className="payout-intro">
      <div className="caption">Team payments</div>
      <h2 id="payroll-title">12 people.<br/><em>One set of signatures.</em></h2>
      <p>Send a single payment or run payroll in BNB or USDT. Everyone gets paid in one transaction.</p>
    </div>
    <div className="payout-stack">
      <article className="paper slip">
        <div className="row slip-heading">
          <img src={mark} alt="" width="26" height="26" />Payroll slip
          <span className="eyebrow" title={payroll.safe}>{short(payroll.safe)}</span>
        </div>
        <div className="amount">
          <span className="eyebrow">Pay from Safe · 12 people</span>
          <h3>0.000024 <small>BNB</small></h3>
          {step === 3 && <span className="stamp">Paid</span>}
        </div>
        <ol className="payees">{payroll.recipients.map(([name, address, amount]) =>
          <li key={address}>
            <span><b>{name}</b><code title={address}>{short(address)}</code></span>
            <span>{amount} BNB</span>
          </li>)}</ol>
        <p className="more-payees">and 9 more</p>
        <div className="tear" />
        <div className="row spread">
          <span className="eyebrow">Approvals</span>
          <span className="count">{Math.max(0, step - 1)} of 2 signed</span>
        </div>
        <div className="lines" ref={lines}>{['Ana', 'Ben'].map((name, i) => <div key={name}>
          <div className="ink">{step > i ? <strong>{name}</strong> : '×'}</div>
          <span className="caption-name">{step > i + 1 && <Check size={15}/>} {name}</span>
        </div>)}</div>
      </article>
    </div>
    <div className="row payout-actions">
      <a href={`#/verify/${payroll.tx}`}>Check this payment <ArrowUpRight size={18}/></a>
      <button className="secondary" onClick={replay} aria-label="Replay signing"><RotateCcw/>Replay</button>
    </div>
  </section>;
}

export function Home() {
  const rooms = savedRooms();
  const [restoring, setRestoring] = useState(false);
  const open = (trial = false) => {
    const secret = newSecret();
    saveRoom({ secret, name: 'Signing room', opened: true, trial });
    location.hash = `/room/${secret}`;
  };
  return <main className="home">
    <section className="hero">
      <div className="pitch">
        <Chain />
        <h1>Sign together.<br /><em>Stay private.</em></h1>
        <p>Approve payroll together from a Safe on BNB Chain. Nym protects signers’ IP addresses. Private pay keeps payees off the Safe’s public slip.</p>
        <div className="row starts">
          <button id="try" onClick={() => open(true)}>Try it now <ArrowRight /></button>
          <button id="new-room" className="secondary" onClick={() => open()}>Open a signing room</button>
        </div>
        {!!rooms.length && <a className="return" href="#rooms">My rooms ({rooms.length})</a>}
        <button id="restore-wallet" className="return" onClick={() => setRestoring(true)}>Restore a wallet</button>
        {restoring && <Modal title="Wallet backup" close={() => setRestoring(false)}><Backup restore /></Modal>}
      </div>
      <Letter />
    </section>
    {!!rooms.length && <section id="rooms" className="band">
      <h2>My rooms</h2>
      <div className="rooms">{rooms.map((r) => <a key={r.secret} href={`#/room/${r.secret}`}>
        {r.name} <code>{short(r.secret)}</code><ArrowUpRight size={18} />
      </a>)}</div>
    </section>}
    <PayrollPreview />
    <section id="how" className="band">
      <div className="caption">How it works</div>
      <div className="steps">{steps.map(({icon: Icon, title, body}, i) => <div key={title}>
        <div className="row"><Icon /><span className="eyebrow">0{i+1}</span></div>
        <h3>{title}</h3><p>{body}</p>
      </div>)}</div>
    </section>
    <section className="band privacy">
      <div><h2>Who sees what?</h2><a href="#/protect">What we protect <ArrowUpRight size={17} /></a></div>
      <div>
        <p><b>BNB Chain</b> shows the Safe, approving wallets and amounts. Public payments also show recipients.</p>
        <p><b><a href="#/pay">Private pay</a></b> gives each person a note in a shared pool. The withdrawal address and amount are public, so timing and amounts can still give someone away.</p>
        <p><b>The mailbox</b> sees message times and sizes, not contents. The service also forwards blockchain requests, which include public wallet data.</p>
        <p><b>Anyone with the link</b> can read requests and notes. The link alone can’t authorize payments. Only Safe owners can sign.</p>
        <p><b>The site host, Nym directory and entry gateway</b> can see your IP. If Nym drops, messages and chain requests stop rather than going direct.</p>
      </div>
    </section>
  </main>;
}
