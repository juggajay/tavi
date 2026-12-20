// This bounds the whole request, including queues and prerequisites. Individual
// command and probe limits still apply. The guard owns cancellation first; clients
// leave time for its final response instead of abandoning valid prerequisite work.
export const STARTUP_MS = 10 * 60_000;
export const STARTUP_CLIENT_MS = STARTUP_MS + 5_000;
