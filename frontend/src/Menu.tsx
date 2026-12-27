import { DownOutlined, MenuOutlined } from "@ant-design/icons";
import { Button, Drawer, Dropdown } from "antd";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from 'react-i18next';
import Account from "./components/Account";
import { WITH_AUTH } from "./components/fetch";

const RootMenu = ({ selectedKey }: { selectedKey: string }) => {
    const { t, i18n } = useTranslation();
    const [open, setOpen] = useState(false);
    const active = selectedKey === '/create-experiment' ? '/console' : selectedKey;

    const main = [
        ['/console', t('menu.experiments')],
        ['/llms', t('menu.llmConfigs')],
        ['/maps', t('menu.maps')],
        ['/agents', t('menu.agents')],
        ['/workflows', t('menu.workflows')],
        ['/survey', t('menu.survey')],
    ];
    const agents = [
        ['/agent-templates', t('menu.agentTemplates')],
        ['/profiles', t('menu.profiles')],
        ['/skills', t('menu.skills')],
    ];
    const more = [
        ...(WITH_AUTH ? [['/bill', t('menu.bill')]] : []),
        ['https://agentsociety2.readthedocs.io/', t('menu.documentation')],
        ['https://agentsociety2.fiblab.net', t('menu.v2')],
        ['https://github.com/tsinghua-fib-lab/agentsociety/', t('menu.github')],
    ];
    const title = [...main, ...agents, ...more].find(([path]) => path === active)?.[1];
    useEffect(() => {
        document.documentElement.lang = i18n.resolvedLanguage || 'zh';
        document.title = title ? title + ' · AgentSociety' : 'AgentSociety';
    }, [title, i18n.resolvedLanguage]);

    const link = ([path, label]: string[]) => path.startsWith('/')
        ? <Link key={path} to={path} aria-current={active === path ? 'page' : undefined}
            onClick={() => setOpen(false)}>{label}</Link>
        : <a key={path} href={path} target="_blank" rel="noopener noreferrer">{label} ↗</a>;

    const group = (label: string, links: string[][]) => (
        <Dropdown trigger={['click']} menu={{
            items: links.map(item => ({ key: item[0], label: link(item) })),
            selectedKeys: [active],
        }}>
            <button type="button" className={links.some(([path]) => path === active) ? 'active' : ''}>
                {label} <DownOutlined />
            </button>
        </Dropdown>
    );

    return (
        <>
            <nav className="primary-nav" aria-label={t('menu.navigation')}>
                {main.slice(0, 3).map(link)}
                {group(t('menu.agents'), [main[3], ...agents])}
                {main.slice(4).map(link)}
                {group(t('menu.more'), more)}
            </nav>
            <div className="header-actions">
                <Button type="text" onClick={() => i18n.changeLanguage(i18n.resolvedLanguage === 'en' ? 'zh' : 'en')}>
                    {i18n.resolvedLanguage === 'en' ? '中文' : 'English'}
                </Button>
                {WITH_AUTH && <Account />}
                <Button type="text" className="show-menu" icon={<MenuOutlined />} aria-expanded={open}
                    aria-label={t('menu.navigation')} onClick={() => setOpen(true)} />
            </div>
            <Drawer title={t('menu.navigation')} open={open} onClose={() => setOpen(false)} width={320}>
                <nav className="mobile-nav" aria-label={t('menu.navigation')}>
                    {main.map(link)}
                    <hr />
                    {agents.map(link)}
                    <hr />
                    {more.map(link)}
                </nav>
            </Drawer>
        </>
    );
};

export default RootMenu;
