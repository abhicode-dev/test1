// Per-server circuit breaker: CLOSED -> OPEN after N consecutive failures -> HALF_OPEN after a
// cool-down -> CLOSED on a successful probe (or back to OPEN on a failed probe).
// Only infrastructure failures count (transport errors, timeouts, 5xx-style tool errors);
// business outcomes such as NOT_FOUND or FORBIDDEN never trip the breaker.

export class CircuitOpenError extends Error {
  constructor(serverId, retryInMs) {
    super(`Circuit breaker OPEN for ${serverId}; failing fast (retry in ${Math.max(0, Math.round(retryInMs))} ms).`);
    this.code = 'CIRCUIT_OPEN';
    this.retryInMs = retryInMs;
  }
}

export class CircuitBreaker {
  constructor(serverId, { failureThreshold = 3, resetTimeoutMs = 10000, halfOpenMaxCalls = 1 } = {}) {
    this.serverId = serverId;
    this.config = { failureThreshold, resetTimeoutMs, halfOpenMaxCalls };
    this.reset();
  }

  reset() {
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openedAt = null;
    this.halfOpenInFlight = 0;
    this.history = [];
    this.stats = { successes: 0, failures: 0, rejected: 0 };
  }

  configure(cfg = {}) {
    const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
    this.config = {
      failureThreshold: clamp(cfg.failureThreshold, 1, 20, this.config.failureThreshold),
      resetTimeoutMs: clamp(cfg.resetTimeoutMs, 100, 120000, this.config.resetTimeoutMs),
      halfOpenMaxCalls: clamp(cfg.halfOpenMaxCalls, 1, 5, this.config.halfOpenMaxCalls)
    };
  }

  transition(to, reason) {
    if (this.state === to) return;
    this.history.push({ from: this.state, to, reason, at: new Date().toISOString() });
    if (this.history.length > 50) this.history.shift();
    this.state = to;
  }

  /** Throws CircuitOpenError if the call must fail fast. Returns a token to settle the call. */
  acquire() {
    if (this.state === 'OPEN') {
      const elapsed = Date.now() - this.openedAt;
      if (elapsed < this.config.resetTimeoutMs) { this.stats.rejected++; throw new CircuitOpenError(this.serverId, this.config.resetTimeoutMs - elapsed); }
      this.transition('HALF_OPEN', 'cool-down elapsed');
      this.halfOpenInFlight = 0;
    }
    if (this.state === 'HALF_OPEN') {
      if (this.halfOpenInFlight >= this.config.halfOpenMaxCalls) { this.stats.rejected++; throw new CircuitOpenError(this.serverId, 0); }
      this.halfOpenInFlight++;
      return { probe: true };
    }
    return { probe: false };
  }

  /** Returns a token without recording an outcome (e.g. a connection preflight that succeeded). */
  release(token) {
    if (token?.probe) this.halfOpenInFlight = Math.max(0, this.halfOpenInFlight - 1);
  }

  success(token) {
    this.stats.successes++;
    this.consecutiveFailures = 0;
    if (token?.probe) { this.halfOpenInFlight = Math.max(0, this.halfOpenInFlight - 1); this.transition('CLOSED', 'probe succeeded'); }
  }

  failure(token, reason) {
    this.stats.failures++;
    this.consecutiveFailures++;
    if (token?.probe) {
      this.halfOpenInFlight = Math.max(0, this.halfOpenInFlight - 1);
      this.openedAt = Date.now();
      this.transition('OPEN', `probe failed: ${reason}`);
      return;
    }
    if (this.state === 'CLOSED' && this.consecutiveFailures >= this.config.failureThreshold) {
      this.openedAt = Date.now();
      this.transition('OPEN', `${this.consecutiveFailures} consecutive failures (last: ${reason})`);
    }
  }

  snapshot() {
    return {
      state: this.state, consecutiveFailures: this.consecutiveFailures, config: this.config, stats: this.stats,
      openedAt: this.openedAt ? new Date(this.openedAt).toISOString() : null,
      retryInMs: this.state === 'OPEN' ? Math.max(0, this.config.resetTimeoutMs - (Date.now() - this.openedAt)) : 0,
      history: this.history.slice(-10)
    };
  }
}
