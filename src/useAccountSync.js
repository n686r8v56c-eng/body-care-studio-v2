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
      onStatus: status => {
        if (active) setState(previous => ({ ...previous, user, status }));
      }
    });
    sync.start().finally(() => {
      if (active) setState(previous => ({ ...previous, user, ready: true }));
    });
    return () => {
      active = false;
      sync.stop();
    };
  }, [client, user, namespace, makeDevice]);
  return state.user === user ? state : { ready: false, status: 'loading' };
}
