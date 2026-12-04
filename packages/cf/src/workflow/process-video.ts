import {
  failPipeline,
  NonRetryableStepError,
  PipelineError,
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

/**
 * A class name Workflows may store. `error.name` is caller-controlled, so a value that is not an
 * identifier (a secret written into the name) is replaced with `unknown`.
 */
const ERROR_CLASS = /^[A-Za-z_$][A-Za-z0-9_$]{0,40}$/;

function errorClass(error: unknown): string {
  return error instanceof Error && ERROR_CLASS.test(error.name) ? error.name : 'unknown';
}

/**
 * The only failure Workflows may persist: the step name and the error class.
 * The upstream message and `cause` stay off the object, so a key or transcript quoted by a
 * provider cannot reach the step log.
 */
function workflowStepFailure(step: string, error: unknown): Error {
  const code = errorClass(error);
  const failure = new Error(`${step}: ${code}`);
  failure.name = code;
  return failure;
}

const PIPELINE_STEP = /^Processing failed in step ([A-Za-z0-9_-]+)$/;

/**
 * What `run` throws after the version is marked failed. A wrapped pipeline failure names its step;
 * the class is taken from the cause when there is one, and neither the cause nor its message is copied.
 * A pipeline error with no cause keeps its own short sentence: that sentence is written for admins
 * and does not quote the provider.
 */
function failureForWorkflow(error: unknown): Error {
  if (error instanceof PipelineError) {
    const step = PIPELINE_STEP.exec(error.message)?.[1];
    if (step) {
      if (error.errorClass && ERROR_CLASS.test(error.errorClass)) {
        const failure = new Error(`${step}: ${error.errorClass}`);
        failure.name = error.errorClass;
        return failure;
      }
      return workflowStepFailure(step, error.cause == null ? error : error.cause);
    }
    if (error.cause == null) {
      const clean = new Error(error.message);
      clean.name = 'PipelineError';
      return clean;
    }
    return workflowStepFailure('pipeline', error.cause);
  }
  return workflowStepFailure('pipeline', error);
}

/** Adapts the core `StepRunner` to Workflow steps. */
export function workflowStepRunner(step: WorkflowStep): StepRunner {
  return {
    do: <T>(name: string, fn: () => Promise<T>) =>
      step.do(name, STEP_CONFIG, async () => {
        try {
          return (await fn()) as Rpc.Serializable<T>;
        } catch (error) {
          // Retrying cannot fix these: fail the step at once. The message is ours, and the cause is not copied.
          if (error instanceof NonRetryableStepError) throw new NonRetryableError(error.message);
          // A pipeline failure is already a short, non-sensitive sentence. Anything else is reduced
          // before Workflows records the step error.
          if (error instanceof PipelineError && error.cause == null) throw error;
          throw workflowStepFailure(name, error);
        }
      }) as Promise<T>,
    sleep: (name, ms) => step.sleep(name, ms),
    waitForEvent: async <T = unknown>(
      name: string,
      opts: { type: string; timeoutMs: number },
    ): Promise<T | null> => {
      const seconds = Math.max(1, Math.ceil(opts.timeoutMs / 1000));
      try {
        const event = await step.waitForEvent<Rpc.Serializable<T>>(name, {
          type: opts.type,
          timeout: `${seconds} seconds`,
        });
        return event.payload as T;
      } catch {
        // Timeout waiting for callback: return null so the pipeline polls status as a safety net.
        return null;
      }
    },
  };
}

/**
 * The durable video processing workflow. All orchestration lives in core's `runPipeline`; this class only maps
 * steps onto Workflow steps and, when the pipeline gives up, marks the version failed (step `mark-failed`).
 * The error thrown back to Workflows names the step and the error class. An upstream message and
 * `cause` are left off that object. A pipeline error that already has a short sentence and no cause
 * keeps that sentence.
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
      throw failureForWorkflow(error);
    }
  }
}
