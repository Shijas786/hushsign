import { useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, Feather, Fingerprint, Mail, Wallet } from 'lucide-react';
import { formatEther } from 'viem';
import { unit } from './core/safe';
import { verifyPayment, type Proof } from './core/verify';
import { savedRooms, saveRoom, unlocked, walletState } from './core/local';
import { newSecret } from './core/seal';
import { Backup } from './Backup';
import { Act, Chain, Modal, Payees, Problem, scan, short } from './ui';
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
  { icon: Mail, title: 'Set up a Safe', body: 'Invite signers into a private room. Choose how many approvals you need, or open an existing Safe.' },
  { icon: Feather, title: 'Approve payroll', body: 'Ask each payee to turn on Private pay. Signers check the slip and approve one batch of up to five pool deposits.' },
  { icon: Wallet, title: 'Withdraw privately', body: 'Each payee owns their note. They choose a fresh address and review the fee of 0.1% plus estimated gas before withdrawing.' },
];

const payroll = '0x234a6f594e9f50f259849193ea924bbef829d2b175354d6dfc04dabab5f91864';

function PayrollPreview() {
  const [proof, setProof] = useState<Proof>();
  return <section id="receipt" className="band payout" aria-labelledby="payroll-title">
    <div className="payout-intro">
      <div className="caption">BSC testnet · Private payroll</div>
      <h2 id="payroll-title">Two payees.<br/><em>One set of signatures.</em></h2>
      <p>Check a real payroll without joining a room. The chain shows both USDT deposits and who signed, but not who got paid.</p>
    </div>
    <div className="payout-stack">
      <article className="paper slip">
        <div className="row slip-heading">
          <img src={mark} alt="" width="26" height="26" />Payroll slip
          <span className="eyebrow" title={payroll}>{short(payroll)}</span>
        </div>
        {proof ? <div role="status">
          <div className="amount">
            <span className="eyebrow" title={proof.safe}>Safe · {short(proof.safe)}</span>
            <h3>{formatEther(proof.value)} <small>{unit(proof)}</small></h3>
            <span className="stamp">Paid</span>
          </div>
          <Payees payment={proof}/>
          <div className="tear" />
          <div className="row spread">
            <span className="eyebrow">Approvals</span>
            <span className="count">{proof.signers.length} signed · {proof.threshold} required</span>
          </div>
          <div className="lines">{proof.signers.map((address, i) => <div key={address}>
            <div className="ink"><strong>Signer {i + 1}</strong></div>
            <span className="caption-name" title={address}><Check size={15}/> {short(address)}</span>
          </div>)}</div>
        </div> : <div className="form">
          <Fingerprint className="accent" />
          <h3>Check the signatures</h3>
          <p>Read the deposits and verify the Safe’s approvals at the payment block. No wallet or gas needed.</p>
          <Act id="check-payroll" busy="Checking payroll through Nym…" run={async () => {
            setProof(await verifyPayment(payroll));
          }}>Verify through Nym <ArrowRight /></Act>
        </div>}
      </article>
    </div>
    <div className="row payout-actions">
      <a href={scan('tx', payroll)} target="_blank" rel="noreferrer">View on BscScan <ArrowUpRight size={18}/></a>
      <a href="#/routing">Routing report <ArrowRight size={18}/></a>
    </div>
  </section>;
}

export async function startRoom(trial: boolean) {
  const secret = newSecret();
  await saveRoom({ secret, name: 'Signing room', opened: true, trial });
  location.hash = `/room/${secret}`;
}

export function Home() {
  const rooms = savedRooms();
  const [restoring, setRestoring] = useState(false);
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState('');
  const open = async (trial = false) => {
    if (!unlocked()) {
      location.hash = trial ? '/public' : '/start';
      return;
    }
    setOpening(true);
    try { await startRoom(trial); }
    catch { setProblem('Could not save this room. Check browser storage and reload.'); }
    finally { setOpening(false); }
  };
  return <main className="home">
    <section className="hero">
      <div className="pitch">
        <Chain />
        <h1>Sign together.<br /><em>Stay private.</em></h1>
        <p>Pay your team in BNB or USDT from a Safe. Nym hides signers’ IP addresses from the RPC provider. Private pay keeps payee addresses off the public slip.</p>
        <div className="row starts">
          <button id="new-room" disabled={opening} onClick={() => open()}>Start private payroll <ArrowRight /></button>
          <a href="#/pay"><Wallet size={18}/> Get paid</a>
        </div>
        <div className="row shortcuts">
          {unlocked() ? <a href="#/dashboard">Dashboard</a> : walletState() !== 'new' && <a href="#/dashboard">Unlock my wallet</a>}
          <button id="try" disabled={opening} onClick={() => open(true)}>Try a public payment</button>
          <button id="restore-wallet" onClick={() => setRestoring(true)}>Restore a wallet</button>
        </div>
        {problem && <Problem message={problem} />}
        {restoring && <Modal title="Wallet backup" close={() => setRestoring(false)}><Backup restore /></Modal>}
      </div>
      <div className="proof-link">
        <Letter />
        <a className="receipt-tab" href="#receipt">
          <Fingerprint aria-hidden="true"/>
          <span>Verify a real payroll<small>2 USDT deposits · No wallet needed</small></span>
          <ArrowRight aria-hidden="true"/>
        </a>
      </div>
    </section>
    {!!rooms.length && <section id="rooms" className="band">
      <h2>My rooms</h2>
      <div className="rooms">{rooms.map((r, i) => <a key={r.secret} href={`#/room/${r.secret}`}>
        <span>{r.name === 'Signing room' ? `Signing room ${rooms.length - i}` : r.name}{r.trial && <small> · Automated signer</small>}</span><ArrowUpRight size={18} />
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
