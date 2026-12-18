export class WorkflowEntrypoint<Env = unknown, Params = unknown> {
  constructor(public readonly env: Env) {}
  // The test shim only supports module loading; Worker execution uses the
  // platform-provided WorkflowEntrypoint implementation.
}

export type WorkflowEvent<Params = unknown> = { payload: Params };
export type WorkflowStep = {
  do<T>(name: string, options: unknown, callback: () => Promise<T>): Promise<T>;
  sleep(name: string, duration: string): Promise<void>;
};
