import { ArrowRight, ArrowUpRight, Feather, Mail, Stamp } from 'lucide-react';
import { savedRooms, saveRoom } from './core/local';
import { newSecret } from './core/seal';
import { Chain, short } from './ui';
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

export function Home() {
  const rooms = savedRooms();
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
        <p>Approve payments from a shared Safe on BNB Chain. Nym hides each signer’s IP address, while approving wallets stay public.</p>
        <div className="row starts">
          <button id="try" onClick={() => open(true)}>Try it now <ArrowRight /></button>
          <button id="new-room" className="secondary" onClick={() => open()}>Open a signing room</button>
        </div>
        {!!rooms.length && <a className="return" href="#rooms">My rooms ({rooms.length})</a>}
      </div>
      <Letter />
    </section>
    {!!rooms.length && <section id="rooms" className="band">
      <h2>My rooms</h2>
      <div className="rooms">{rooms.map((r) => <a key={r.secret} href={`#/room/${r.secret}`}>
        {r.name} <code>{short(r.secret)}</code><ArrowUpRight size={18} />
      </a>)}</div>
    </section>}
    <section id="how" className="band">
      <div className="caption">How it works</div>
      <div className="steps">{steps.map(({icon: Icon, title, body}, i) => <div key={title}>
        <div className="row"><Icon /><span className="eyebrow">0{i+1}</span></div>
        <h3>{title}</h3><p>{body}</p>
      </div>)}</div>
    </section>
    <section className="band privacy">
      <div><h2>Who sees what?</h2><a href="#/routing">Inspect your routes <ArrowUpRight size={17} /></a></div>
      <div>
        <p><b>BNB Chain</b> shows the wallets that approved the payment, the amount and recipient. Nym hides signers’ IP addresses from the chain, not wallet activity.</p>
        <p><b>The mailbox</b> sees message times and sizes, not contents. The service also forwards blockchain requests, which include public wallet data.</p>
        <p><b>Anyone with the link</b> can read requests and notes. The link alone can’t authorize payments. Only Safe owners can sign.</p>
        <p><b>The site host, Nym directory and entry gateway</b> can see your IP. If Nym drops, messages and chain requests stop rather than going direct.</p>
      </div>
    </section>
  </main>;
}
