import { useCallback, useEffect, useRef, useState } from 'react';

/** Load on mount and refresh on demand. Only the latest request may update state. */
export function useAsyncResource<T>(
    load: () => Promise<T>,
    onError: (error: unknown) => void,
    initialValue: T,
) {
    const [data, setData] = useState(initialValue);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const requestId = useRef<symbol | null>(null);

    const request = useCallback(() => {
        const id = Symbol();
        requestId.current = id;
        return load().then(
            value => {
                if (id !== requestId.current) return;
                setData(value);
                setFailed(false);
            },
            error => {
                if (id !== requestId.current) return;
                setFailed(true);
                onError(error);
            },
        ).finally(() => {
            if (id === requestId.current) setLoading(false);
        });
    }, [load, onError]);

    useEffect(() => {
        void request();
        return () => { requestId.current = null; };
    }, [request]);

    const reload = useCallback(() => {
        setLoading(true);
        return request();
    }, [request]);

    return { data, loading, failed, reload };
}
