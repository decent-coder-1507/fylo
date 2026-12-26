/** worked: did a job, look for the next one. waiting: nothing can run now, but look again later. idle: nothing to do. */
export type StepResult = "worked" | "waiting" | "idle";

const MAX_DELAY_MS = 60 * 60_000;

/**
 * Runs one kind of background job, one at a time. The jobs themselves are rows in the database, so nothing is
 * lost in a restart. It only looks at the database when it is woken or when work is still outstanding, which lets
 * a serverless database go to sleep.
 */
export class JobLane {
    private step?: () => Promise<StepResult>;
    private running = false;
    private wokenWhileRunning = false;
    private timer?: NodeJS.Timeout;
    private errorsInARow = 0;

    constructor(private readonly name: string, private readonly retryDelayMs = 60_000) {}

    public start(step: () => Promise<StepResult>): void {
        this.step = step;
        this.wake();
    }

    /** Finishes the current job, if any, and takes no more. */
    public stop(): void {
        this.step = undefined;
        clearTimeout(this.timer);
    }

    /** Call after adding a job. Does nothing in a process that does not run jobs. */
    public wake(): void {
        if (!this.step) return;
        if (this.running) {
            this.wokenWhileRunning = true;
            return;
        }
        clearTimeout(this.timer);
        void this.run();
    }

    private async run(): Promise<void> {
        this.running = true;
        let result: StepResult = "idle";
        let delay = this.retryDelayMs;
        try {
            do {
                this.wokenWhileRunning = false;
                result = this.step ? await this.step() : "idle";
                this.errorsInARow = 0;
            } while (this.step && (result === "worked" || this.wokenWhileRunning));
        } catch (error) {
            delay = Math.min(this.retryDelayMs * 2 ** this.errorsInARow++, MAX_DELAY_MS);
            console.error(`[${this.name}] Stopped by an error, trying again in ${Math.round(delay / 1000)}s:`, error);
            result = "waiting";
        }
        this.running = false;

        if (this.step && result === "waiting") {
            this.timer = setTimeout(() => this.wake(), delay);
            this.timer.unref();
        }
    }
}

export const previewLane = new JobLane("Previews");
export const aiLane = new JobLane("AI");
