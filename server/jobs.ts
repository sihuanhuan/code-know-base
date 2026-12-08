import { EventEmitter } from "node:events";
import { Store, id, now } from "./store.ts";
import type { Job } from "./types.ts";
export class Jobs {
  events = new EventEmitter();
  private controllers = new Map<string, AbortController>();
  constructor(private store: Store) {
    for (const job of store.jobs().filter((j) => j.status === "running"))
      store.put("job", {
        ...job,
        status: "failed",
        endedAt: now(),
        error: "服务重启，任务已中断；请重新运行",
      });
  }
  start(
    repoId: string | null,
    kind: string,
    title: string,
    task: (
      job: Job,
      log: (message: string, type?: string) => void,
      signal: AbortSignal,
    ) => Promise<unknown>,
  ): Job {
    const job: Job = {
      id: id(),
      repoId,
      kind,
      title,
      status: "running",
      createdAt: now(),
      endedAt: null,
      events: [],
      error: null,
      result: null,
    };
    const control = new AbortController();
    this.controllers.set(job.id, control);
    const save = () => {
      this.store.put("job", job);
      this.events.emit("change", job);
    };
    const log = (message: string, type = "progress") => {
      job.events.push({ at: now(), type, message: message.slice(0, 2000) });
      job.events = job.events.slice(-120);
      save();
    };
    save();
    void Promise.resolve()
      .then(() => task(job, log, control.signal))
      .then((result) => {
        job.result = result;
        job.status = control.signal.aborted
          ? "cancelled"
          : (result as { partial?: boolean })?.partial
            ? "partial"
            : "completed";
      })
      .catch((e: Error) => {
        job.status = control.signal.aborted ? "cancelled" : "failed";
        job.error = e.message;
        log(e.message, "error");
      })
      .finally(() => {
        job.endedAt = now();
        this.controllers.delete(job.id);
        save();
      });
    return job;
  }
  cancel(key: string) {
    const controller = this.controllers.get(key);
    if (!controller) return false;
    controller.abort();
    return true;
  }
}
