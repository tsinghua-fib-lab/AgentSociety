import * as React from 'react';
import { Drawer, Skeleton, Space, Tag } from 'antd';
import { ArrowRightOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { skillPresentation } from './skillPresentation';

type Props = {
  title: string;
  description?: string;
  presentation?: ReturnType<typeof skillPresentation>;
  label?: string;
  tags?: React.ReactNode;
  icon: React.ReactNode;
  accent: string;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  onOpenDetail?: () => void;
  loading?: boolean;
};

export function versionTag(version?: string): React.ReactNode {
  const raw = version?.trim();
  return raw ? <Tag>{raw.startsWith('v') ? raw : `v${raw}`}</Tag> : null;
}

export function SkillEntryCard({
  title, description, presentation, label, tags, icon, accent, actions, children, onOpenDetail, loading,
}: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = React.useState(false);
  const summary = presentation?.summary || description || t('skillManagement.noDescription');
  return (
    <article className="skill-entry" style={{ '--entry-color': presentation?.accent ?? accent } as React.CSSProperties}>
      <span className="skill-entry-icon" aria-hidden>{presentation?.icon ?? icon}</span>
      <div className="skill-entry-heading">
        <h5 className="skill-entry-title">
          <button type="button" title={title} aria-haspopup="dialog"
            onClick={() => { setOpen(true); onOpenDetail?.(); }}>
            {presentation?.title ?? title}
          </button>
        </h5>
        {presentation && <span className="skill-entry-id">{title}</span>}
      </div>
      <p className="skill-entry-summary">{summary}</p>
      {label && <span className="skill-entry-label" title={label}>{label}</span>}
      {actions && <div className="skill-entry-actions">{actions}</div>}
      <ArrowRightOutlined className="skill-entry-chevron" aria-hidden />
      <Drawer
        rootClassName="skill-reader"
        title={presentation ? <>{presentation.title}<span className="skill-reader-id">{title}</span></> : title}
        size="min(560px, 100vw)"
        open={open}
        onClose={() => setOpen(false)}
        destroyOnHidden
      >
        {tags && <Space wrap size={[4, 6]}>{tags}</Space>}
        {description && <p>{description}</p>}
        {loading ? <Skeleton active paragraph={{ rows: 4 }} /> : children}
      </Drawer>
    </article>
  );
}
