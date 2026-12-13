import { useCallback, useEffect, useRef, useState, type DependencyList } from "react";

interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

export function useAsync<T>(
  factory: () => Promise<T>,
  deps: DependencyList,
  options: { keepPrevious?: boolean } = {},
): AsyncState<T> & { reload: () => void; setData: (value: T | null) => void } {
  const [state, setState] = useState<AsyncState<T>>({
    data: null,
    loading: true,
    error: null,
  });
  const [nonce, setNonce] = useState(0);
  const keepPrevious = options.keepPrevious ?? false;
  const reload = useCallback(() => setNonce((value) => value + 1), []);
  const setData = useCallback((value: T | null) => {
    setState((previous) => ({ ...previous, data: value }));
  }, []);
  const previous = useRef<T | null>(null);

  useEffect(() => {
    let active = true;
    setState((previous) => ({
      data: keepPrevious ? previous.data : null,
      loading: true,
      error: null,
    }));
    factory()
      .then((data) => {
        if (!active) return;
        previous.current = data;
        setState({ data, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setState({
          data: keepPrevious ? previous.current : null,
          loading: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  return { ...state, reload, setData };
}
