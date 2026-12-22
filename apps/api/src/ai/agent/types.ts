/**
 * @file types.ts
 * @description Infrastructure types for the LangGraph-backed agent adapter:
 *              the repurpose plan→act→reflect graph state and a per-run
 *              trajectory recorder. These types never cross the
 *              `AgentOrchestrationPort` boundary — the port stays
 *              technology-free.
 * @layer infrastructure
 */

import type { TrajectoryStep } from "@ports/core";

/**
 * Records per-node trajectory steps for one agent run. The deterministic CI
 * trajectory-eval asserts against `snapshot()` (node order, step count, cost).
 * One instance per run (not shared) so concurrent runs never interleave.
 */
export class TrajectoryRecorder {
  private readonly steps: TrajectoryStep[] = [];

  /**
   * @method record
   * @description Times `fn`, captures token cost + tool calls, appends a step.
   * @param node - Graph node name.
   * @param fn - The node body; returns its state delta plus optional cost.
   * @returns The node's state delta.
   */
  async record<TDelta>(
    node: string,
    fn: () => Promise<{ delta: TDelta; tokenCost?: number; toolCalls?: readonly string[] }>
  ): Promise<TDelta> {
    const startedAt = new Date().toISOString();
    const out = await fn();
    this.steps.push({
      node,
      startedAt,
      finishedAt: new Date().toISOString(),
      tokenCost: out.tokenCost ?? 0,
      toolCalls: out.toolCalls ?? [],
    });
    return out.delta;
  }

  /**
   * @method snapshot
   * @description Copies the recorded steps and totals them, for the port's `AgentTrajectory`. Later records do not
   *              change a snapshot already taken.
   * @returns The steps in recording order, their count and the sum of their token costs
   */
  snapshot(): { steps: readonly TrajectoryStep[]; totalSteps: number; totalTokenCost: number } {
    return {
      steps: [...this.steps],
      totalSteps: this.steps.length,
      totalTokenCost: this.steps.reduce((acc, s) => acc + s.tokenCost, 0),
    };
  }
}

/** Decision merged into state when a HITL interrupt is resumed. */
export interface RepurposeHumanDecision {
  approved: boolean;
}
