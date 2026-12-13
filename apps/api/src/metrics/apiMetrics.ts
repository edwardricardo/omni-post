/**
 * @file apiMetrics.ts
 * @description Prometheus metrics collector for HTTP requests, database operations, queue
 *              operations, storage, and provider interactions.
 * @layer infrastructure
 */
import * as client from "prom-client";

/** One answered HTTP request, as the metrics plugin measured it. */
export interface HttpRequestSample {
  readonly method: string;
  /** The matched route's pattern, or the fixed word of an unmatched request; never a raw URL. */
  readonly route: string;
  readonly statusCode: number;
  readonly durationSeconds: number;
  readonly responseBytes?: number;
}

interface ApiMetricsCollector {
  // HTTP request metrics
  httpRequests: client.Counter<string>;
  httpDuration: client.Histogram<string>;
  httpRequestsInFlight: client.Gauge<string>;

  // Database operation metrics
  dbOperations: client.Counter<string>;
  dbDuration: client.Histogram<string>;
  dbConnections: client.Gauge<string>;
  dbErrors: client.Counter<string>;

  // Queue operation metrics
  queueOperations: client.Counter<string>;
  queueDuration: client.Histogram<string>;
  queueDepth: client.Gauge<string>;
  queueErrors: client.Counter<string>;

  // Storage operation metrics
  storageOperations: client.Counter<string>;
  storageDuration: client.Histogram<string>;
  storageErrors: client.Counter<string>;

  // Business logic metrics
  postsCreated: client.Counter<string>;
  postsPublished: client.Counter<string>;
  mediaUploads: client.Counter<string>;
  threadsCreated: client.Counter<string>;
  tweetsCreated: client.Counter<string>;

  // Rate limiting metrics
  rateLimitHits: client.Counter<string>;
  rateLimitBlocks: client.Counter<string>;
  rateLimitBypass: client.Counter<string>;
  rateLimitRequests: client.Counter<string>;
  rateLimitBlocked: client.Counter<string>;
  rateLimitErrors: client.Counter<string>;

  // Security validation metrics
  inputValidationDuration: client.Histogram<string>;
  inputValidationErrors: client.Counter<string>;
  securityThreats: client.Counter<string>;

  // Health and system metrics
  apiHealth: client.Gauge<string>;
  activeConnections: client.Gauge<string>;
  memoryUsage: client.Gauge<string>;
  responseSize: client.Histogram<string>;

  // Error classification
  errorsByType: client.Counter<string>;
  errorsByEndpoint: client.Counter<string>;
  validationErrors: client.Counter<string>;

  // Performance metrics
  renderDuration: client.Histogram<string>;
  previewRequests: client.Counter<string>;
  cacheHitRate: client.Gauge<string>;

  // Provider API metrics
  providerApiCalls: client.Counter<string>;
  providerApiDuration: client.Histogram<string>;
  providerApiErrors: client.Counter<string>;
  providerHealthStatus: client.Gauge<string>;

  // Cache metrics
  cacheOperations: client.Counter<string>;
  cacheDuration: client.Histogram<string>;
  cacheSize: client.Gauge<string>;
  cacheEvictions: client.Counter<string>;
}

/**
 * The API's Prometheus families, registered on the registry it is built with, and the helpers that
 * record on them.
 */
export class ApiMetrics {
  private registry: client.Registry;
  public metrics: ApiMetricsCollector;

  constructor(registry: client.Registry) {
    this.registry = registry;

    // Clear existing metrics to avoid "already registered" errors
    try {
      registry.clear();
    } catch {
      // Ignore errors if registry is already clear
    }

    this.metrics = {
      // HTTP request metrics
      httpRequests: new client.Counter({
        name: "api_http_requests_total",
        help: "Total HTTP requests received",
        labelNames: ["method", "status_code", "route"],
        registers: [registry],
      }),

      httpDuration: new client.Histogram({
        name: "api_http_request_duration_seconds",
        help: "HTTP request duration in seconds",
        labelNames: ["method", "route", "status_class"],
        buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
        registers: [registry],
      }),

      httpRequestsInFlight: new client.Gauge({
        name: "api_http_requests_in_flight",
        help: "Current HTTP requests being processed",
        registers: [registry],
      }),

      // Database operation metrics
      dbOperations: new client.Counter({
        name: "api_db_operations_total",
        help: "Database operations performed",
        labelNames: ["operation", "table", "result"],
        registers: [registry],
      }),

      dbDuration: new client.Histogram({
        name: "api_db_operation_duration_seconds",
        help: "Database operation duration",
        labelNames: ["operation", "table"],
        buckets: [0.001, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2],
        registers: [registry],
      }),

      dbConnections: new client.Gauge({
        name: "api_db_connections_active",
        help: "Active database connections",
        labelNames: ["pool"],
        registers: [registry],
      }),

      dbErrors: new client.Counter({
        name: "api_db_errors_total",
        help: "Database errors by type",
        labelNames: ["error_type", "operation"],
        registers: [registry],
      }),

      // Queue operation metrics
      queueOperations: new client.Counter({
        name: "api_queue_operations_total",
        help: "Queue operations performed",
        labelNames: ["operation", "queue_name", "result"],
        registers: [registry],
      }),

      queueDuration: new client.Histogram({
        name: "api_queue_operation_duration_seconds",
        help: "Queue operation duration",
        labelNames: ["operation", "queue_name"],
        buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
        registers: [registry],
      }),

      queueDepth: new client.Gauge({
        name: "api_queue_depth",
        help: "Current queue depth by queue",
        labelNames: ["queue_name"],
        registers: [registry],
      }),

      queueErrors: new client.Counter({
        name: "api_queue_errors_total",
        help: "Queue operation errors",
        labelNames: ["error_type", "queue_name"],
        registers: [registry],
      }),

      // Storage operation metrics
      storageOperations: new client.Counter({
        name: "api_storage_operations_total",
        help: "Storage operations performed",
        labelNames: ["operation", "provider", "result"],
        registers: [registry],
      }),

      storageDuration: new client.Histogram({
        name: "api_storage_duration_seconds",
        help: "Storage operation duration",
        labelNames: ["operation", "provider"],
        buckets: [0.1, 0.5, 1, 2, 5, 10, 30],
        registers: [registry],
      }),

      storageErrors: new client.Counter({
        name: "api_storage_errors_total",
        help: "Storage operation errors",
        labelNames: ["error_type", "operation", "provider"],
        registers: [registry],
      }),

      // Business logic metrics
      postsCreated: new client.Counter({
        name: "api_posts_created_total",
        help: "Posts created via API",
        labelNames: ["project_id", "locale"],
        registers: [registry],
      }),

      postsPublished: new client.Counter({
        name: "api_posts_published_total",
        help: "Posts enqueued for publication",
        labelNames: ["channel_id", "scheduled"],
        registers: [registry],
      }),

      mediaUploads: new client.Counter({
        name: "api_media_uploads_total",
        help: "Media files uploaded",
        labelNames: ["media_type", "status"],
        registers: [registry],
      }),

      threadsCreated: new client.Counter({
        name: "api_threads_created_total",
        help: "Threads created via API",
        labelNames: ["strategy", "post_id"],
        registers: [registry],
      }),

      tweetsCreated: new client.Counter({
        name: "api_tweets_created_total",
        help: "Tweets created in threads",
        labelNames: ["thread_id"],
        registers: [registry],
      }),

      // Rate limiting metrics
      rateLimitHits: new client.Counter({
        name: "api_rate_limit_hits_total",
        help: "Rate limit evaluations",
        labelNames: ["client_ip", "allowed"],
        registers: [registry],
      }),

      rateLimitBlocks: new client.Counter({
        name: "api_rate_limit_blocks_total",
        help: "Requests blocked by rate limiting",
        labelNames: ["client_ip", "endpoint"],
        registers: [registry],
      }),

      rateLimitBypass: new client.Counter({
        name: "api_rate_limit_bypass_total",
        help: "Rate limit bypasses",
        labelNames: ["reason"],
        registers: [registry],
      }),

      rateLimitRequests: new client.Counter({
        name: "api_rate_limit_requests_total",
        help: "Total rate limit evaluations",
        labelNames: ["status", "path"],
        registers: [registry],
      }),

      rateLimitBlocked: new client.Counter({
        name: "api_rate_limit_blocked_total",
        help: "Requests blocked by advanced rate limiting",
        labelNames: ["type", "path"],
        registers: [registry],
      }),

      rateLimitErrors: new client.Counter({
        name: "api_rate_limit_errors_total",
        help: "Rate limiting system errors",
        labelNames: ["error_type"],
        registers: [registry],
      }),

      // Security validation metrics
      inputValidationDuration: new client.Histogram({
        name: "api_input_validation_duration_seconds",
        help: "Time spent on input validation",
        labelNames: ["validation_type"],
        buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1],
        registers: [registry],
      }),

      inputValidationErrors: new client.Counter({
        name: "api_input_validation_errors_total",
        help: "Input validation errors",
        labelNames: ["error_type", "endpoint"],
        registers: [registry],
      }),

      securityThreats: new client.Counter({
        name: "api_security_threats_total",
        help: "Security threats detected",
        labelNames: ["threat_type", "endpoint"],
        registers: [registry],
      }),

      // Health and system metrics
      apiHealth: new client.Gauge({
        name: "api_health_status",
        help: "API health status (1=healthy, 0=unhealthy)",
        registers: [registry],
      }),

      activeConnections: new client.Gauge({
        name: "api_active_connections",
        help: "Currently active connections",
        registers: [registry],
      }),

      memoryUsage: new client.Gauge({
        name: "api_memory_usage_bytes",
        help: "API memory usage in bytes",
        labelNames: ["type"],
        registers: [registry],
      }),

      responseSize: new client.Histogram({
        name: "api_response_size_bytes",
        help: "HTTP response size in bytes",
        labelNames: ["endpoint", "status_class"],
        buckets: [100, 1000, 10000, 100000, 1000000],
        registers: [registry],
      }),

      // Error classification
      errorsByType: new client.Counter({
        name: "api_errors_by_type_total",
        help: "Errors classified by type and source",
        labelNames: ["component", "error_type", "recoverable"],
        registers: [registry],
      }),

      errorsByEndpoint: new client.Counter({
        name: "api_errors_by_endpoint_total",
        help: "Errors by endpoint and status code",
        labelNames: ["endpoint", "status_code", "error_category"],
        registers: [registry],
      }),

      validationErrors: new client.Counter({
        name: "api_validation_errors_total",
        help: "Input validation errors",
        labelNames: ["endpoint", "field", "validation_type"],
        registers: [registry],
      }),

      // Performance metrics
      renderDuration: new client.Histogram({
        name: "api_render_duration_seconds",
        help: "Content rendering duration",
        labelNames: ["provider", "content_type"],
        buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
        registers: [registry],
      }),

      previewRequests: new client.Counter({
        name: "api_preview_requests_total",
        help: "Preview requests by provider and type",
        labelNames: ["provider", "content_type"],
        registers: [registry],
      }),

      cacheHitRate: new client.Gauge({
        name: "api_cache_hit_rate",
        help: "Cache hit rate percentage",
        labelNames: ["cache_type"],
        registers: [registry],
      }),

      // Provider API metrics
      providerApiCalls: new client.Counter({
        name: "provider_api_calls_total",
        help: "Total API calls to social media providers",
        labelNames: ["provider", "operation", "status"],
        registers: [registry],
      }),

      providerApiDuration: new client.Histogram({
        name: "provider_api_duration_seconds",
        help: "Provider API call duration",
        labelNames: ["provider", "operation"],
        buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60],
        registers: [registry],
      }),

      providerApiErrors: new client.Counter({
        name: "provider_api_errors_total",
        help: "Provider API errors by type",
        labelNames: ["provider", "error_type", "operation"],
        registers: [registry],
      }),

      providerHealthStatus: new client.Gauge({
        name: "provider_health_status",
        help: "Provider health status (1=healthy, 0=unhealthy)",
        labelNames: ["provider"],
        registers: [registry],
      }),

      // Cache metrics
      cacheOperations: new client.Counter({
        name: "cache_operations_total",
        help: "Total cache operations",
        labelNames: ["operation", "cache_type", "result"],
        registers: [registry],
      }),

      cacheDuration: new client.Histogram({
        name: "cache_operation_duration_seconds",
        help: "Cache operation duration",
        labelNames: ["operation", "cache_type"],
        buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1],
        registers: [registry],
      }),

      cacheSize: new client.Gauge({
        name: "cache_size_bytes",
        help: "Current cache size in bytes",
        labelNames: ["cache_type"],
        registers: [registry],
      }),

      cacheEvictions: new client.Counter({
        name: "cache_evictions_total",
        help: "Total cache evictions",
        labelNames: ["cache_type", "reason"],
        registers: [registry],
      }),
    };

    // Set initial healthy state
    this.metrics.apiHealth.set(1);
  }

  /**
   * @method startRequest
   * @description Counts one request in flight.
   * @returns The function that ends it; a second call changes nothing, so a request ended twice
   *          is still counted out once
   */
  startRequest(): () => void {
    this.metrics.httpRequestsInFlight.inc();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.metrics.httpRequestsInFlight.dec();
    };
  }

  /**
   * @method recordRequest
   * @description Records one answered request: its count and its duration, its response size when
   *              known, and, for a status of 400 or above, one error of its route.
   * @param sample - The request's method, route label, status, duration and response size
   */
  recordRequest(sample: HttpRequestSample): void {
    const { method, route, statusCode, durationSeconds, responseBytes } = sample;
    const statusClass = `${Math.floor(statusCode / 100)}xx`;
    const status = String(statusCode);
    this.metrics.httpRequests.inc({ method, status_code: status, route });
    this.metrics.httpDuration.observe(
      { method, route, status_class: statusClass },
      durationSeconds
    );
    if (responseBytes !== undefined) {
      this.metrics.responseSize.observe(
        { endpoint: route, status_class: statusClass },
        responseBytes
      );
    }
    if (statusCode >= 400) {
      this.metrics.errorsByEndpoint.inc({
        endpoint: route,
        status_code: status,
        error_category: statusCode >= 500 ? "server_error" : "client_error",
      });
    }
  }

  /**
   * @method recordDbOperation
   * @description Starts timing one database operation.
   * @param operation - The operation's kind
   * @param table - The table it acts on
   * @returns The function that ends it with its result
   */
  recordDbOperation(operation: string, table: string): (result: "success" | "error") => void {
    const timer = this.metrics.dbDuration.startTimer({ operation, table });

    return (result: "success" | "error") => {
      timer();
      this.metrics.dbOperations.inc({ operation, table, result });
    };
  }

  /**
   * @method recordQueueOperation
   * @description Starts timing one queue operation.
   * @param operation - The operation's kind
   * @param queueName - The queue it acts on
   * @returns The function that ends it with its result
   */
  recordQueueOperation(
    operation: string,
    queueName: string
  ): (result: "success" | "error") => void {
    const timer = this.metrics.queueDuration.startTimer({ operation, queue_name: queueName });

    return (result: "success" | "error") => {
      timer();
      this.metrics.queueOperations.inc({ operation, queue_name: queueName, result });
    };
  }

  /**
   * @method recordStorageOperation
   * @description Starts timing one storage operation.
   * @param operation - The operation's kind
   * @param provider - The storage provider it acts on
   * @returns The function that ends it with its result
   */
  recordStorageOperation(
    operation: string,
    provider: string
  ): (result: "success" | "error") => void {
    const timer = this.metrics.storageDuration.startTimer({ operation, provider });

    return (result: "success" | "error") => {
      timer();
      this.metrics.storageOperations.inc({ operation, provider, result });
    };
  }

  /**
   * @method recordError
   * @description Counts one error by the component that raised it and its type.
   * @param component - The component that raised it
   * @param errorType - The error's type
   * @param isRecoverable - Whether the component recovers from it
   */
  recordError(component: string, errorType: string, isRecoverable: boolean): void {
    this.metrics.errorsByType.inc({
      component,
      error_type: errorType,
      recoverable: isRecoverable ? "true" : "false",
    });
  }

  /**
   * @method recordValidationError
   * @description Counts one input that failed validation.
   * @param endpoint - The endpoint that received it
   * @param field - The field that failed
   * @param validationType - The rule it failed
   */
  recordValidationError(endpoint: string, field: string, validationType: string): void {
    this.metrics.validationErrors.inc({ endpoint, field, validation_type: validationType });
  }

  /**
   * @method recordRateLimit
   * @description Counts one rate-limit decision, and a block when it refused a known endpoint.
   * @param clientIp - The key the decision was made for
   * @param allowed - Whether the request was let through
   * @param endpoint - The endpoint the request was for, when known
   */
  recordRateLimit(clientIp: string, allowed: boolean, endpoint?: string): void {
    this.metrics.rateLimitHits.inc({ client_ip: clientIp, allowed: allowed ? "true" : "false" });

    if (!allowed && endpoint) {
      this.metrics.rateLimitBlocks.inc({ client_ip: clientIp, endpoint });
    }
  }

  /**
   * @method setHealthy
   * @description Sets the health gauge to healthy.
   */
  setHealthy(): void {
    this.metrics.apiHealth.set(1);
  }

  /**
   * @method setUnhealthy
   * @description Sets the health gauge to unhealthy.
   */
  setUnhealthy(): void {
    this.metrics.apiHealth.set(0);
  }

  /**
   * @method updateMemoryUsage
   * @description Sets the memory gauges from the process's current usage.
   */
  updateMemoryUsage(): void {
    const memUsage = process.memoryUsage();
    this.metrics.memoryUsage.set({ type: "rss" }, memUsage.rss);
    this.metrics.memoryUsage.set({ type: "heapUsed" }, memUsage.heapUsed);
    this.metrics.memoryUsage.set({ type: "heapTotal" }, memUsage.heapTotal);
    this.metrics.memoryUsage.set({ type: "external" }, memUsage.external);
  }

  /**
   * @method updateQueueDepth
   * @description Sets the depth gauge of one queue.
   * @param queueName - The queue
   * @param depth - Its current depth
   */
  updateQueueDepth(queueName: string, depth: number): void {
    this.metrics.queueDepth.set({ queue_name: queueName }, depth);
  }

  /**
   * @method updateDbConnections
   * @description Sets the active-connection gauge of one database pool.
   * @param pool - The pool
   * @param count - Its active connections
   */
  updateDbConnections(pool: string, count: number): void {
    this.metrics.dbConnections.set({ pool }, count);
  }

  /**
   * @method updateActiveConnections
   * @description Sets the gauge of currently active connections.
   * @param count - The active connections
   */
  updateActiveConnections(count: number): void {
    this.metrics.activeConnections.set(count);
  }

  /**
   * @method getRegistry
   * @description Returns the registry the families are registered on.
   * @returns The registry
   */
  getRegistry(): client.Registry {
    return this.registry;
  }

  /**
   * @method recordProviderApiCall
   * @description Starts timing one call to a social provider's API.
   * @param provider - The provider called
   * @param operation - The operation called
   * @returns The function that ends it with its status
   */
  recordProviderApiCall(
    provider: string,
    operation: string
  ): (status: "success" | "error") => void {
    const timer = this.metrics.providerApiDuration.startTimer({ provider, operation });

    return (status: "success" | "error") => {
      timer();
      this.metrics.providerApiCalls.inc({ provider, operation, status });
    };
  }

  /**
   * @method recordProviderError
   * @description Counts one error a social provider's API returned.
   * @param provider - The provider
   * @param errorType - The error's type
   * @param operation - The operation that failed
   */
  recordProviderError(provider: string, errorType: string, operation: string): void {
    this.metrics.providerApiErrors.inc({ provider, error_type: errorType, operation });
  }

  /**
   * @method updateProviderHealth
   * @description Sets the health gauge of one social provider.
   * @param provider - The provider
   * @param isHealthy - Whether it is healthy
   */
  updateProviderHealth(provider: string, isHealthy: boolean): void {
    this.metrics.providerHealthStatus.set({ provider }, isHealthy ? 1 : 0);
  }

  /**
   * @method recordCacheOperation
   * @description Starts timing one cache operation.
   * @param operation - The operation's kind
   * @param cacheType - The cache it acts on
   * @returns The function that ends it with its result
   */
  recordCacheOperation(
    operation: "get" | "set" | "delete" | "clear",
    cacheType: "memory" | "redis" | "distributed"
  ): (result: "hit" | "miss" | "success" | "error") => void {
    const timer = this.metrics.cacheDuration.startTimer({ operation, cache_type: cacheType });

    return (result: "hit" | "miss" | "success" | "error") => {
      timer();
      this.metrics.cacheOperations.inc({ operation, cache_type: cacheType, result });
    };
  }

  /**
   * @method updateCacheSize
   * @description Sets the size gauge of one cache.
   * @param cacheType - The cache
   * @param sizeInBytes - Its current size in bytes
   */
  updateCacheSize(cacheType: string, sizeInBytes: number): void {
    this.metrics.cacheSize.set({ cache_type: cacheType }, sizeInBytes);
  }

  /**
   * @method recordCacheEviction
   * @description Counts one entry a cache evicted.
   * @param cacheType - The cache
   * @param reason - Why it evicted the entry
   */
  recordCacheEviction(cacheType: string, reason: "size" | "ttl" | "manual"): void {
    this.metrics.cacheEvictions.inc({ cache_type: cacheType, reason });
  }
}
