## Confirm the model works

1. [Resume setup](command:aiSocialScientist.openSetupWizard) and choose a chat model. Keep the recommendation if unsure. For an empty list, fetch models again or type the full model ID and press Enter.
2. Select **Send test message**. This contacts the provider and may incur a small charge. After success, select **Review settings**. A verified, unchanged connection needs no further test.
3. Check the model, URL and API protocol, then select **Save and continue**. Keep the project’s `.env` private. A new project prompts for a topic. Existing topics are preserved.

### If something goes wrong

- **401 / 403** — Go back and check the URL, key, region and model access.
- **429** — Check your quota and rate limits before retrying.
- **Cannot save** — Check write access to the project and settings file, then retry without closing the form.

### Sampling and reasoning

Start with the defaults. In Simulation model settings you can later adjust temperature, protocol and reasoning. Setting temperature to `0` explicitly requests zero. To use the provider default, clear temperature and remove any `temperature` override in the custom request body.
