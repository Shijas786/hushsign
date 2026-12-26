export const canNotify = () => 'Notification' in window && Notification.permission === 'default';

/** The text names no amount or person: it can show on a locked screen. */
export function notify(kind: 'sign' | 'send') {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification('Hushsign', {
      body: kind === 'sign' ? 'A payment is waiting for your signature.' : 'A payment is signed and ready to send.',
      tag: 'hushsign',
    });
    n.onclick = () => { window.focus(); n.close(); };
  } catch {
    // Phone browsers only allow notifications from a service worker. The tab title still shows the count.
  }
}
