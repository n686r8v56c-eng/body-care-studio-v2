import { useEffect, useState, useRef } from 'react';
import { createAccountSync } from './accountSync.js';

export function useAccountSync(client, user, namespace, makeDevice) {
  const syncRef=useRef(null);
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
    syncRef.current=sync;
    let restoring = true;
    const pauseRestore = () => { restoring = false; };

    const showApp = () => {
      if (active) setState(previous => ({ ...previous, user, ready: true }));
    };
    // Keep content editors unmounted until the initial restore attempt finishes.
    // The loading screen reports progress; touching it must not cancel restoration.
    const deadline = null;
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
      if(syncRef.current===sync)syncRef.current=null;
    };
  }, [client, user, namespace, makeDevice]);
  return state.user === user ? {...state,readConflicts:()=>syncRef.current?.readConflicts()??Promise.reject(Error('계정 연결 필요')),chooseConflict:(item,choice)=>syncRef.current?.chooseConflict(item,choice)??Promise.reject(Error('계정 연결 필요'))} : { ready: false, status: 'loading' };
}
