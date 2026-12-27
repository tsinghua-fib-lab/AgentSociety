import { Alert, Button } from 'antd';
import { useTranslation } from 'react-i18next';

export default function LoadError({ retry, loading }: { retry: () => void, loading?: boolean }) {
    const { t } = useTranslation();
    return (
        <Alert type="error" showIcon message={t('common.loadFailed')}
            action={<Button onClick={retry} loading={loading}>{t('common.retry')}</Button>} />
    );
}
