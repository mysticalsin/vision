import type { Workflow as WorkflowPort } from '@vision/core';
import type { ProcessVideoParams } from './process-video.js';

/** The `Workflow` port over a Cloudflare Workflows binding: starts one ProcessVideoWorkflow instance per call. */
export class CloudflareWorkflow implements WorkflowPort {
  constructor(private readonly binding: Workflow<ProcessVideoParams>) {}

  async start(versionId: string, instanceId: string): Promise<string> {
    // The caller chose this id and stored it on the version before this call.
    if (instanceId.length < 1 || instanceId.length > 100) {
      throw new Error('workflow instance id is too long');
    }
    const instance = await this.binding.create({
      id: instanceId,
      params: { versionId },
    });
    return instance.id;
  }

  async notify(instanceId: string, eventType: string, payload?: unknown): Promise<void> {
    if (instanceId.length < 1 || instanceId.length > 100) return;
    const instance = await this.binding.get(instanceId);
    await instance.sendEvent({ type: eventType, payload });
  }
}
