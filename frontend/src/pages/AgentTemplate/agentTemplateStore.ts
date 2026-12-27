import { makeAutoObservable } from 'mobx';
import { MonacoSuggestionItem } from '../../components/MonacoPromptEditor';
import { ApiAgentParam, ApiAgentTemplate, BlockContextInfo } from '../../types/agentTemplate';
import React from 'react';
import { fetchCustom } from '../../components/fetch';
import { profiles } from './profile';

export class AgentTemplateStore {
  agentParam: ApiAgentParam | null = null;
  suggestions: MonacoSuggestionItem[] = [];
  agentType?: string;
  agentClass?: string;
  agentClasses: { value: string; label: string }[] = [];
  loadingAgentClasses: boolean = false;
  loadingParams = false;
  loadFailed = false;
  blockContexts: BlockContextInfo[] = [];

  constructor() {
    makeAutoObservable(this, {}, { autoBind: true });
  }

  setAgentInfo(info: ApiAgentParam | null) {
    this.agentParam = info;
  }

  setSuggestions(suggestions: MonacoSuggestionItem[]) {
    this.suggestions = suggestions;
  }

  async setAgentType(type: string | undefined) {
    this.agentType = type;
    this.agentClass = undefined;
    this.setAgentInfo(null);
    this.setSuggestions([]);
    this.setAgentClasses([]);
    this.loadingParams = false;
    this.loadFailed = false;
    if (type) await this.fetchAgentClasses(type);
    else this.setLoadingAgentClasses(false);
  }

  async setAgentClass(agentClass: string | undefined) {
    this.agentClass = agentClass;
    this.setAgentInfo(null);
    this.setSuggestions([]);
    this.loadFailed = false;
    await this.fetchAgentInfo();
  }

  setAgentClasses(classes: { value: string; label: string }[]) {
    this.agentClasses = classes;
  }

  setLoadFailed(failed: boolean) {
    this.loadFailed = failed;
  }

  finishLoadingParams() {
    this.loadingParams = false;
  }

  setLoadingAgentClasses(loading: boolean) {
    this.loadingAgentClasses = loading;
  }

  setBlockContexts(contexts: BlockContextInfo[]) {
    this.blockContexts = contexts;
  }

  async fetchAgentClasses(agentType: string) {
    this.setLoadingAgentClasses(true);
    try {
      const response = await fetchCustom(`/api/agent-classes?agent_type=${encodeURIComponent(agentType)}`);
      if (!response.ok) throw new Error(String(response.status));
      const { data } = await response.json();
      if (!Array.isArray(data)) throw new Error('Invalid agent classes');
      if (this.agentType === agentType) this.setAgentClasses(data);
    } catch (error) {
      if (this.agentType === agentType) this.setLoadFailed(true);
      console.error('Failed to load agent classes', error);
    } finally {
      if (this.agentType === agentType) this.setLoadingAgentClasses(false);
    }
  }

  async fetchAgentInfo() {
    const { agentType, agentClass } = this;
    this.loadingParams = Boolean(agentType && agentClass);
    if (!agentType || !agentClass) return;
    const current = () => this.agentType === agentType && this.agentClass === agentClass;
    try {
      const params = new URLSearchParams({ agent_type: agentType, agent_class: agentClass });
      const response = await fetchCustom(`/api/agent-param?${params}`);
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json();
      if (!current()) return;
      if (data.data) {
        const newAgentInfo = data.data as ApiAgentParam;
        this.setAgentInfo(newAgentInfo);

        // Generate suggestions
        const profileSuggestions = profiles.map((profile) => ({
          label: profile.name,
          detail: profile.description
        }));

        const contextSuggestions = newAgentInfo.context.map((value) => ({
          label: value.name,
          detail: value.description || `Type: ${value.type}`
        }));

        const statusSuggestions = newAgentInfo.status_attributes.map((attr) => ({
          label: attr.name,
          detail: attr.description || `Type: ${attr.type}`
        }));
        if (this.agentType === 'citizen') {
          this.setSuggestions([
            { label: 'profile', children: profileSuggestions },
            { label: 'context', children: contextSuggestions },
            { label: 'status', children: statusSuggestions }
          ]);
        } else if (this.agentType === 'supervisor') {
          this.setSuggestions([
            { label: 'context', children: contextSuggestions },
            { label: 'status', children: statusSuggestions }
          ]);
        }
      } else {
        throw new Error('Missing agent parameters');
      }
    } catch (err) {
      if (!current()) return;
      console.error('Failed to fetch agent parameters:', err);
      this.setLoadFailed(true);
      this.setAgentInfo(null);
      this.setSuggestions([]);
    } finally {
      if (current()) this.finishLoadingParams();
    }
  }

  async fetchTemplateById(id: string) {
    const response = await fetchCustom(`/api/agent-templates/${encodeURIComponent(id)}`);
    if (!response.ok) throw new Error(String(response.status));
    const template = (await response.json()).data as ApiAgentTemplate;
    if (!template?.agent_type || !template.agent_class) throw new Error('Invalid template');
    await this.setAgentType(template.agent_type);
    if (this.loadFailed) throw new Error('Failed to load agent classes');
    await this.setAgentClass(template.agent_class);
    if (!this.agentParam) throw new Error('Failed to load agent parameters');
    return template;
  }

  async saveTemplate(templateData: Partial<ApiAgentTemplate>, id?: string) {
    const path = id ? `/api/agent-templates/${encodeURIComponent(id)}` : '/api/agent-templates';
    const res = await fetchCustom(path, {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(templateData),
    });

    if (!res.ok) {
      const errorData = await res.json();
      if (errorData.detail) {
        throw new Error(typeof errorData.detail === 'object' ? JSON.stringify(errorData.detail) : errorData.detail);
      }
      throw new Error(String(res.status));
    }

    return true;
  }
}

export const AgentTemplateStoreContext = React.createContext<AgentTemplateStore>(null!);
