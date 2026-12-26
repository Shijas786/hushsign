import { useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { makeBackup, restoreBackup } from './core/backup';
import { me } from './core/local';
import { Act, short } from './ui';

const LONG_ENOUGH = 10;

function Save() {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [saved, setSaved] = useState(false);
  return <>
    <p>The file holds your signing key and room links, locked with a password. Without the password, nobody can open it, including us.</p>
    <label>Password<input id="backup-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
    <label>Repeat password<input id="backup-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
    <Act id="backup" local busy="Locking the file…" run={async () => {
      if (password.length < LONG_ENOUGH) throw new Error(`Use at least ${LONG_ENOUGH} characters.`);
      if (password !== again) throw new Error('The passwords do not match.');
      const url = URL.createObjectURL(new Blob([await makeBackup(password)], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `hushsign-${me().address.slice(0, 8)}.json` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setSaved(true);
    }}><Download />Download backup</Act>
    {saved && <p role="status">Backup created. Keep the file and its password in separate places.</p>}
  </>;
}

function Restore() {
  const [file, setFile] = useState<File>();
  const [password, setPassword] = useState('');
  const [sure, setSure] = useState(false);
  return <>
    <p>This brings back the wallet and rooms from a backup file. Nothing is uploaded.</p>
    <label>Backup file<input id="restore-file" type="file" accept=".json,application/json" onChange={(e) => setFile(e.target.files?.[0])} /></label>
    <label>Password<input id="restore-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
    <label className="check"><input id="restore-sure" type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
      <span>Replace this browser’s wallet {short(me().address)}. I’ve backed it up or don’t need it.</span></label>
    <Act id="restore" local busy="Opening the file…" disabled={!file || !password || !sure} run={async () => {
      await restoreBackup(await file!.text(), password);
      location.reload();
    }}><Upload />Restore wallet</Act>
  </>;
}

export function Backup({restore = false}: {restore?: boolean}) {
  const [restoring, setRestoring] = useState(restore);
  return <div className="form">
    <div className="tabs">
      <button type="button" aria-pressed={!restoring} onClick={() => setRestoring(false)}>Back up</button>
      <button type="button" id="to-restore" aria-pressed={restoring} onClick={() => setRestoring(true)}>Restore</button>
    </div>
    {restoring ? <Restore /> : <Save />}
  </div>;
}
