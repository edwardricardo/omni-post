/**
 * @file apiMetrics.test-helpers.ts
 * @description What the API's metrics suites read a registry with: a fresh registry per case, the
 *   value of a counter's or a gauge's series, and the samples a family holds.
 * @layer infrastructure
 */
import * as client from "prom-client";

/** One sample of a family: its value and its labels. */
export interface Sample {
  readonly value: number;
  readonly labels: Readonly<Record<string, string | number | undefined>>;
}

/**
 * @description Builds a registry of its own, so a case reads only the series it produced.
 * @returns An empty registry
 */
export function createTestRegistry(): client.Registry {
  return new client.Registry();
}

/**
 * @description Reads the value of one series of a counter.
 * @param counter - The counter to read
 * @param labels - The labels the series must carry; the first series when absent
 * @returns The value of the series, or 0 when the counter holds no such series
 */
export async function getCounterValue(
  counter: client.Counter,
  labels?: Record<string, string>
): Promise<number> {
  const metrics = await counter.get();
  if (labels) {
    const matching = metrics.values.find((v) =>
      Object.keys(labels).every((key) => v.labels[key] === labels[key])
    );
    return matching?.value ?? 0;
  }
  return metrics.values[0]?.value ?? 0;
}

/**
 * @description Reads the value of one series of a gauge.
 * @param gauge - The gauge to read
 * @param labels - The labels the series must carry; the first series when absent
 * @returns The value of the series, or 0 when the gauge holds no such series
 */
export async function getGaugeValue(
  gauge: client.Gauge,
  labels?: Record<string, string>
): Promise<number> {
  const metrics = await gauge.get();
  if (labels) {
    const matching = metrics.values.find((v) =>
      Object.keys(labels).every((key) => v.labels[key] === labels[key])
    );
    return matching?.value ?? 0;
  }
  return metrics.values[0]?.value ?? 0;
}

/**
 * @description Reads the samples a family holds, each as its value and its labels. A histogram
 *   holds several series for one label set (its buckets, `_sum` and `_count`), and `metricName`
 *   keeps the samples of the one series it names.
 * @param family - The family to read
 * @param metricName - The series to keep, such as `api_http_request_duration_seconds_count`;
 *   every sample when absent
 * @returns The samples, in the order the family holds them
 */
export async function samplesOf(family: client.Metric, metricName?: string): Promise<Sample[]> {
  const { values } = await family.get();
  return values
    .filter(
      (sample) =>
        metricName === undefined || ("metricName" in sample && sample.metricName === metricName)
    )
    .map(({ value, labels }) => ({ value, labels }));
}
