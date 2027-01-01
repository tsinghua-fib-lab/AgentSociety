import * as React from 'react';
import type { AgentTool } from '../../aiCli/agentTools';
import type { SetupClient } from '../../aiCli/providerSetup';

export const AgentPreferences = React.createContext<{
  enabled: readonly AgentTool[];
  clients: SetupClient[];
  tool: AgentTool;
  client: SetupClient;
  selectClient: (tool: AgentTool) => void;
} | null>(null);

export function useAgentPreferences() {
  const prefs = React.useContext(AgentPreferences);
  if (!prefs) { throw new Error('AgentPreferences is required'); }
  return prefs;
}
