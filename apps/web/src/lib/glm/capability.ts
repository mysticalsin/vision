interface GpuAdapter {
  features: { has(name: string): boolean };
}

interface Gpu {
  requestAdapter(): Promise<GpuAdapter | null>;
}

/** WebGPU, shader-f16, and deviceMemory of at least 8 when the browser reports it. */
export async function glmDeviceReady(): Promise<boolean> {
  const nav = navigator as Navigator & { deviceMemory?: number; gpu?: Gpu };
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory < 8) return false;
  if (!nav.gpu) return false;
  try {
    const adapter = await nav.gpu.requestAdapter();
    return adapter?.features.has('shader-f16') ?? false;
  } catch {
    return false;
  }
}
