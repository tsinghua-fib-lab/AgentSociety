/** One live snapshot per burst, only while the chart or usage dialog is mounted. */
export class GatewayUsageFeed {
  private visible = false;
  private timer?: ReturnType<typeof setTimeout>;
  private busy = false;
  private dirty = false;

  constructor(
    private readonly publish: () => Promise<void>,
    private readonly interval = 750
  ) {}

  setVisible(visible: boolean) {
    this.visible = visible;
    if (!visible) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.dirty = false;
    }
  }

  changed() {
    if (!this.visible) {
      return;
    }
    this.dirty = true;
    if (this.timer || this.busy) {
      return;
    }
    this.timer = setTimeout(async () => {
      this.timer = undefined;
      this.busy = true;
      this.dirty = false;
      try {
        await this.publish();
      } catch {
        /* Keep the last snapshot. A later update or explicit refresh retries. */
      } finally {
        this.busy = false;
        if (this.dirty) {
          this.changed();
        }
      }
    }, this.interval);
  }
}
