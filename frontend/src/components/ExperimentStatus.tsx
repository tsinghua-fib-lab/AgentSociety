import { useTranslation } from 'react-i18next';

const states = ['waiting', 'running', 'completed', 'failed', 'stopped'];

export default function ExperimentStatus({ status }: { status: number }) {
    const { t } = useTranslation();
    if (!states[status]) return <span>—</span>;
    return (
        <span className={'experiment-status ' + states[status]}>
            {t(`console.statusEnum.${status}`)}
        </span>
    );
}
