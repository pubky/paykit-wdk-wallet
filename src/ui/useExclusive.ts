// Runs one task of a screen at a time. `running` names it, for spinners and
// locked inputs. A second tap does nothing, also before React renders again:
// only a ref changes at once.
import { useRef, useState } from 'react';

export function useExclusive<Name extends string>() {
  const inFlight = useRef(false);
  const [running, setRunning] = useState<Name | null>(null);

  const exclusive = async (name: Name, task: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRunning(name);
    try {
      await task();
    } finally {
      inFlight.current = false;
      setRunning(null);
    }
  };

  return { running, exclusive };
}
