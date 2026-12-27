## Where does the service run?

Choose **Start later** to browse and edit files. The backend supports skills, module discovery and replay.

1. [Resume setup](command:aiSocialScientist.openSetupWizard) at **Backend**. Leave a running backend in place.
2. On a new machine, select **Check Python**. Scan for a compatible environment or enter the full path to its Python executable. Validate to check Python and `agentsociety2`.
3. After validation, select **Save** at the top, return to the wizard and start the backend. Verify its running status and port in Overview.

### Do I need to start it every time?

Turn on **Start backend automatically** here or in **Overview**. The switch saves immediately. Next time you open a project with a model key, the extension will try to start the backend. **Start later** skips this session only. Turning the switch off leaves a running service alone.

### Startup failed

[Show backend logs](command:aiSocialScientist.showBackendLogs). For missing modules, check the selected environment. If the port is in use, check for a running service before trying again.

A running backend needs a restart to load a changed model. Wait for active tasks to finish first.
