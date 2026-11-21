import {
  failPipeline,
  NonRetryableStepError,
  runPipeline,
  type PipelineDeps,
  type StepRunner,
} from '@vision/core';
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { NonRetryableError } from 'cloudflare:workflows';

export interface ProcessVideoParams {
  versionId: string;
}

/**
 * Retry policy for every step, handled by Cloudflare Workflows itself: 3 retries, 10 s then 20 s then 40 s,
 * and a step that runs longer than 15 minutes counts as failed.
 */
export const STEP_CONFIG = {
  retries: { limit: 3, delay: '10 seconds', backoff: 'exponential' },
  timeout: '15 minutes',
} as const;

/** Adapts the core `StepRunner` to Workflow steps. */
export function workflowStepRunner(step: WorkflowStep): StepRunner {
  return {
    do: <T>(name: string, fn: () => Promise<T>) =>
      step.do(name, STEP_CONFIG, async () => {
        try {
          return (await fn()) as Rpc.Serializable<T>;
        } catch (error) {
          // Retrying cannot fix these: fail the step at once.
          if (error instanceof NonRetryableStepError) throw new NonRetryableError(error.message);
          throw error;
        }
      }) as Promise<T>,
    sleep: (name, ms) => step.sleep(name, ms),
  };
}

/**
 * The durable video processing workflow. All orchestration lives in core's `runPipeline`; this class only maps
 * steps onto Workflow steps and, when the pipeline gives up, marks the version failed (step `mark-failed`).
 * The app's Worker subclasses it to say how to build the dependencies from its own bindings and config.
 */
export abstract class ProcessVideoWorkflowBase<Env> extends WorkflowEntrypoint<
  Env,
  ProcessVideoParams
> {
  protected abstract createDeps(env: Env): PipelineDeps;

  override async run(event: Readonly<WorkflowEvent<ProcessVideoParams>>, step: WorkflowStep) {
    const { versionId } = event.payload;
    const deps = { ...this.createDeps(this.env), runId: event.instanceId };
    const runner = workflowStepRunner(step);
    try {
      await runPipeline(deps, versionId, runner);
    } catch (error) {
      await runner.do('mark-failed', async () => {
        await failPipeline(deps, versionId, error);
        return { versionId };
      });
      throw error;
    }
  }
}
