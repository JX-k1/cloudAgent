import { assertNotCancelled, HardwareJobCancelledError } from "./cancellation";

export function limit(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n >= 1 && n <= 64 ? n : fallback;
}

export class ResourcePool {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly capacity: number) {}

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    assertNotCancelled(signal);
    if (this.active < this.capacity) this.active++;
    else await new Promise<void>((resolve, reject) => {
      const grant = () => {
        signal?.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        this.queue.splice(this.queue.indexOf(grant), 1);
        reject(new HardwareJobCancelledError());
      };
      this.queue.push(grant);
      signal?.addEventListener("abort", cancel, { once: true });
    });
    try {
      assertNotCancelled(signal);
      return await work();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}

export const modelPool = new ResourcePool(limit("HW_MODEL_CONCURRENCY", 2));
export const kicadPool = new ResourcePool(limit("HW_KICAD_CONCURRENCY", 1));
