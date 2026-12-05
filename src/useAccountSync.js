import { useEffect, useState } from 'react';
import { createAccountSync } from './accountSync.js';

export function useAccountSync(client, user, namespace, makeDevice) {
  const [state, setState] = useState({ user: null, ready: false, status: 'loading' });
  useEffect(() => {
    if (!client || !user) return;
    let active = true;
    setState({ user, ready: false, status: 'loading' });
    const sync = createAccountSync({
      client, user, namespace, device: makeDevice(user),
      onStatus: (status, progress) => {
        if (active) setState(previous => ({ ...previous, user, status, progress }));
      },
      onRestored: () => {
        if (active) setState(previous => ({ ...previous, restored: (previous.restored || 0) + 1 }));
      }
    });
    let restoring = true;
    const pauseRestore = () => { restoring = false; };
    document.addEventListener('pointerdown', pauseRestore, true);
    document.addEventListener('keydown', pauseRestore, true);
    const showApp = () => {
      if (active) setState(previous => ({ ...previous, user, ready: true }));
    };
    const deadline = setTimeout(showApp, 3500);
    function finishStartup() {
      clearTimeout(deadline);
      document.removeEventListener('pointerdown', pauseRestore, true);
      document.removeEventListener('keydown', pauseRestore, true);
      showApp();
    }
    sync.start(() => active && restoring).finally(finishStartup);
    return () => {
      active = false;
      finishStartup();
      sync.stop();
    };
  }, [client, user, namespace, makeDevice]);
  return state.user === user ? state : { ready: false, status: 'loading' };
}
