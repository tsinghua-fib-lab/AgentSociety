export default {
    table: {
        simulationTime: "Simulation time",
        records: "Experiment runs",
        id: "ID",
        name: "Name",
        numDay: "Days",
        status: "Status",
        currentDay: "Current Day",
        currentTime: "Current Time",
        config: "Config",
        error: "Error",
        inputTokens: "Input Tokens",
        outputTokens: "Output Tokens",
        createdAt: "Created At",
        updatedAt: "Updated At",
        action: "Action"
    },
    statusEnum: {
        "0": "Not Started",
        "1": "Running",
        "2": "Completed",
        "3": "Failed",
        "4": "Stopped"
    },
    buttons: {
        goto: "Replay",
        stop: "Stop",
        detail: "Detail",
        viewLog: "View Log",
        export: "Export All",
        exportArtifacts: "Export Artifacts",
        delete: "Delete",
        createExperiment: "Create Experiment"
    },
    modals: {
        experimentDetail: "Experiment Detail",
        experimentLog: "Experiment Log",
        refresh: "Refresh",
        manualRefresh: "Manual refresh",
        refreshing: "Refreshing...",
        refreshIntervals: {
            oneSecond: "Every 1 second",
            fiveSeconds: "Every 5 seconds",
            tenSeconds: "Every 10 seconds",
            thirtySeconds: "Every 30 seconds"
        }
    },
    confirmations: {
        stopExperiment: "Stop this experiment?",
        deleteExperiment: "Delete this experiment?"
    },
    messages: {
        stopSuccess: "Experiment stopped",
        stopFailed: "Failed to stop experiment:",
        deleteSuccess: "Experiment deleted",
        deleteFailed: "Failed to delete experiment:",
        noToken: "No token found, please login"
    }
}; 