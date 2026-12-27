import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchCustom } from '../components/fetch';
import { useAsyncResource } from './useAsyncResource';

export async function loadList<T>(path: string): Promise<T[]> {
    const response = await fetchCustom(path);
    if (!response.ok) throw new Error(`${path} returned ${response.status}`);
    const { data } = await response.json();
    if (!Array.isArray(data)) throw new Error(`Invalid list from ${path}`);
    return data;
}

export function useResourceList<T>(path: string) {
    const { t } = useTranslation();
    const load = useCallback(() => loadList<T>(path), [path]);
    const onError = useCallback((error: unknown) => console.error(t('common.loadFailed'), error), [t]);
    return useAsyncResource(load, onError, []);
}
