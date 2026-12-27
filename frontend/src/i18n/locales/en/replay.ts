export default {
    day: "Day {{day}}",
    chatbox: {
        tabs: {
            reflection: "Reflection",
            agent: "Agent",
            user: "User",
            survey: "Survey",
            metrics: "Metrics"
        },
        survey: {
            deleted: "Survey {{id}} (deleted)",
            send: "Send survey",
            preview: "Preview",
            surveyName: "Survey Name",
            surveySent: "Survey sent. Waiting for the agent’s response.",
            messageSent: "Message sent, you should wait for the agent to save the message into database and respond",
            sendFailed: "Could not send the survey. Try again."
        },
        dialog: {
            sendFailed: "Message failed. Your draft is still here.",
            sendSuccess: "Message sent. Waiting for the agent’s response."
        },
        metrics: {
            latest: "Latest",
            minimum: "Minimum",
            maximum: "Maximum",
            data: "View data",
            noMetrics: "No metrics data available",
            step: "Step",
            value: "Value"
        }
    },
    infoPanel: {
        title: "Agent Information",
        chooseAgent: "Please choose an agent in map",
        unknown: "[Unknown]",
        currentStatus: "Current Status",
        statusHistory: "Status History",
        name: "name",
        id: "ID",
        showAsHeatmap: "Click to show as heatmap",
        gender: "Gender",
        age: "Age",
        education: "Education",
        occupation: "Occupation",
        marriage_status: "Marriage Status",
        persona: "Persona",
        background_story: "Background Story",
        status: "Status"
    },
    timelinePlayer: {
        reload: "Refresh replay",
        previous: "Previous step",
        play: "Play",
        pause: "Pause",
        next: "Next step",
        position: "Replay position",
        speed: "Playback speed",
        mode: "Playback mode",
        replay: "Replay",
        live: "Live",
        stepSpeed: {
            "10s": "10s/step",
            "5s": "5s/step",
            "2s": "2s/step",
            "1s": "1s/step",
            "0.5s": "0.5s/step",
            "0.25s": "0.25s/step",
            "0.1s": "0.1s/step"
        }
    }
}; 