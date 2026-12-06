import { EventEmitter } from "node:events";
import type { StreamEvent } from "@keelboard/shared";

/** In-process fan-out of company-scoped events, consumed by the SSE stream. */
export class Bus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  publish(companyId: string, event: StreamEvent): void {
    this.emitter.emit(`company:${companyId}`, event);
  }

  subscribe(companyId: string, listener: (event: StreamEvent) => void): () => void {
    const key = `company:${companyId}`;
    this.emitter.on(key, listener);
    return () => this.emitter.off(key, listener);
  }
}
