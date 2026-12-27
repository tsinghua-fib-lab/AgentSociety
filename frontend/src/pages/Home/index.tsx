import { ArrowRightOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import City from './City';

export default function Home() {
    const { t } = useTranslation();
    return (
        <section className="intro">
            <div className="intro-copy">
                <a href="https://agentsociety2.fiblab.net" target="_blank" rel="noopener noreferrer">
                    {t('menu.v2')} <ArrowRightOutlined rotate={-45} />
                </a>
                <h1>{t('home.heading')}</h1>
                <p>{t('home.description')}</p>
                <div className="intro-links">
                    <Link className="start" to="/console">{t('home.getStarted')} <ArrowRightOutlined /></Link>
                    <a href="https://agentsociety2.readthedocs.io/" target="_blank" rel="noopener noreferrer">
                        {t('menu.documentation')} <ArrowRightOutlined rotate={-45} />
                    </a>
                    <a href="https://github.com/tsinghua-fib-lab/agentsociety" target="_blank" rel="noopener noreferrer">
                        GitHub <ArrowRightOutlined rotate={-45} />
                    </a>
                </div>
            </div>
            <City />
        </section>
    );
}
