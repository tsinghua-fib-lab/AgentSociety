import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { loadList } from '../components/fetch';
import { useAsyncResource } from './useAsyncResource';

export function useResourceList<T>(path: string) {
    const { t } = useTranslation();
    const load = useCallback(() => loadList<T>(path), [path]);
    const onError = useCallback((error: unknown) => console.error(t('common.loadFailed'), error), [t]);
    return useAsyncResource(load, onError, []);
}
