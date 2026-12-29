import { useCallback, useState } from 'react';

export function useHistory<T>(initialState: T, maxDepth = 40) {
  const [past, setPast] = useState<T[]>([]);
  const [present, setPresent] = useState<T>(initialState);
  const [future, setFuture] = useState<T[]>([]);

  const set = useCallback(
    (next: T | ((prev: T) => T), recordHistory = true) => {
      setPresent((curr) => {
        const resolved = typeof next === 'function' ? (next as (p: T) => T)(curr) : next;
        if (recordHistory) {
          setPast((p) => [...p.slice(-(maxDepth - 1)), curr]);
          setFuture([]);
        }
        return resolved;
      });
    },
    [maxDepth]
  );

  const undo = useCallback(() => {
    setPast((p) => {
      if (p.length === 0) return p;
      const previous = p[p.length - 1];
      setPresent((curr) => {
        setFuture((f) => [curr, ...f]);
        return previous;
      });
      return p.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const next = f[0];
      setPresent((curr) => {
        setPast((p) => [...p, curr]);
        return next;
      });
      return f.slice(1);
    });
  }, []);

  const reset = useCallback((state: T) => {
    setPast([]);
    setPresent(state);
    setFuture([]);
  }, []);

  return {
    state: present,
    set,
    undo,
    redo,
    reset,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
  };
}
