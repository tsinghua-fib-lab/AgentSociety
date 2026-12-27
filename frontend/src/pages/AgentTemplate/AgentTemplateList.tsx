import { listColumns } from '../../components/listColumns';
import { useResourceList } from '../../hooks/useResourceList';
import LoadError from '../../components/LoadError';
import React, { useState } from 'react';
import { Table, Button, Card, Space, message, Tooltip, Input, Popconfirm } from 'antd';
import { SearchOutlined, PlusOutlined, EditOutlined, DeleteOutlined, CopyOutlined, ExportOutlined } from '@ant-design/icons';
import { fetchCustom } from '../../components/fetch';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { ApiAgentTemplate } from '../../types/agentTemplate';


const AgentTemplateList: React.FC = () => {
  const [searchText, setSearchText] = useState('');
  const { t } = useTranslation();

  const { data: templates, loading, failed, reload: loadTemplates } = useResourceList<ApiAgentTemplate>('/api/agent-templates');

  // Handle search
  const handleSearch = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchText(e.target.value);
  };

  // Filter templates based on search text
  const filteredTemplates = templates.filter(template =>
    template.name.toLowerCase().includes(searchText.toLowerCase()) ||
    (template.description && template.description.toLowerCase().includes(searchText.toLowerCase()))
  );

  // Duplicate template
  const handleDuplicate = async (template: ApiAgentTemplate) => {
    try {
      console.log('Duplicating template:', template);
      const duplicateData = {
        ...template,
        name: `${template.name} (Copy)`,
        id: undefined,
      };

      const res = await fetchCustom('/api/agent-templates', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(duplicateData),
      });

      if (!res.ok) {
        const errorData = await res.json();
        console.error('Duplicate API error response:', errorData);
        throw new Error(errorData.detail || 'Failed to duplicate template');
      }

      message.success('Template duplicated successfully');
      loadTemplates();
    } catch (error) {
      console.error('Error duplicating template:', error);
      message.error(error.message || 'Failed to duplicate template');
    }
  };

  // Delete template
  const handleDelete = async (id: string) => {
    try {
      console.log('Attempting to delete template:', id);
      const res = await fetchCustom(`/api/agent-templates/${id}`, {
        method: 'DELETE'
      });

      if (!res.ok) {
        const errorData = await res.json();
        console.error('Delete API error response:', errorData);
        throw new Error(errorData.detail || 'Failed to delete template');
      }

      message.success('Template deleted successfully');
      loadTemplates();
    } catch (error) {
      console.error('Error deleting template:', error);
      message.error(error.message || 'Failed to delete template');
    }
  };

  // Export template
  const handleExport = (template: ApiAgentTemplate) => {
    const dataStr = JSON.stringify(template, null, 2);
    const dataUri = `data:application/json;charset=utf-8,${encodeURIComponent(dataStr)}`;
    const exportFileDefaultName = `${template.name.replace(/\s+/g, '_')}_template.json`;

    const linkElement = document.createElement('a');
    linkElement.setAttribute('href', dataUri);
    linkElement.setAttribute('download', exportFileDefaultName);
    linkElement.click();
  };

  // Table columns
  const columns = [
    {
      title: t('common.name'),
      dataIndex: 'name',
      key: 'name',
    },
    {
      title: t('common.description'),
      dataIndex: 'description',
      key: 'description',
      ellipsis: true
    },
    {
      title: t('template.agentType'),
      dataIndex: 'agent_type',
      key: 'agent_type',
      render: (text: string) => t(`template.agentTypes.${text}`)
    },
    {
      title: t('template.agentClass'),
      dataIndex: 'agent_class',
      key: 'agent_class'
    },
    {
      title: t('common.lastUpdated'),
      dataIndex: 'updated_at',
      key: 'updated_at',
      render: (text: string) => dayjs(text).format('YYYY-MM-DD HH:mm:ss')
    },
    {
      title: t('common.actions'),
      key: 'action',
      render: (_: unknown, record: ApiAgentTemplate) => (
        <Space size="small">
          {
            (record.tenant_id ?? '') !== '' && (
              <Tooltip title={t('common.edit')}>
                <Button aria-label={t('common.edit')} icon={<EditOutlined />} size="small" href={`/agent-templates/edit/${encodeURIComponent(record.id)}`} />
              </Tooltip>
            )
          }
          <Tooltip title={t('common.duplicate')}>
            <Button aria-label={t('common.duplicate')} icon={<CopyOutlined />} size="small" onClick={() => handleDuplicate(record)} />
          </Tooltip>
          <Tooltip title={t('common.export')}>
            <Button aria-label={t('common.export')} icon={<ExportOutlined />} size="small" onClick={() => handleExport(record)} />
          </Tooltip>
          {
            (record.tenant_id ?? '') !== '' && (
              <Tooltip title={t('common.delete')}>
                <Popconfirm
                  title={t('common.deleteConfirm')}
                  onConfirm={() => handleDelete(record.id)}
                  okText={t('common.submit')}
                  cancelText={t('common.cancel')}
                >
                  <Button aria-label={t('common.delete')} icon={<DeleteOutlined />} size="small" danger />
                </Popconfirm>
              </Tooltip>
            )
          }
        </Space>
      )
    }
  ];

  return (
    <Card
      title={<h1>{t('template.title')}</h1>}
      extra={<Button type="primary" icon={<PlusOutlined />} href="/agent-templates/create">{t('template.createNew')}</Button>}
    >
      {failed && <LoadError retry={loadTemplates} loading={loading} />}
      <Input
        allowClear
        prefix={<SearchOutlined />}
        aria-label={t('template.searchPlaceholder')}
        placeholder={t('template.searchPlaceholder')}
        onChange={handleSearch}
        style={{ marginBottom: 16 }}
      />

      <Table
          scroll={filteredTemplates.length ? { x: 850 } : undefined}
          locale={{ emptyText: failed || loading ? null : searchText ? t('common.noMatch') : undefined }}
        className="resource-table"
        columns={listColumns(columns)}
        dataSource={filteredTemplates}
        rowKey="id"
        loading={loading}
        pagination={{ pageSize: 10 }}
      />
    </Card>
  );
};

export default AgentTemplateList;