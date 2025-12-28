/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IChatToolInvocationSerialized } from './chatService.js';

export const IChatToolInsightsService = createDecorator<IChatToolInsightsService>('chatToolInsightsService');

/**
 * Represents a single tool invocation record for insights tracking
 */
export interface IToolInvocationRecord {
	readonly toolId: string;
	readonly toolCallId: string;
	readonly sessionId: string;
	readonly requestId: string;
	readonly timestamp: number;
	readonly isConfirmed: boolean;
	readonly isCompleted: boolean;
	readonly wasDenied: boolean;
	readonly wasSkipped: boolean;
	readonly executionTimeMs?: number;
	readonly source: string;
	readonly fromSubAgent?: boolean;
	readonly invocationMessage?: string;
	readonly pastTenseMessage?: string;
}

/**
 * Aggregated statistics for a specific tool
 */
export interface IToolStats {
	readonly toolId: string;
	readonly totalInvocations: number;
	readonly successfulInvocations: number;
	readonly deniedInvocations: number;
	readonly skippedInvocations: number;
	readonly averageExecutionTimeMs: number;
	readonly confirmationRate: number;
	readonly lastUsed?: number;
	readonly source: string;
}

/**
 * Session-level insights summary
 */
export interface ISessionInsights {
	readonly sessionId: string;
	readonly totalRequests: number;
	readonly totalToolInvocations: number;
	readonly uniqueToolsUsed: number;
	readonly toolsSelectedCount: number;
	readonly toolsActuallyUsedCount: number;
	readonly confirmationRate: number;
	readonly averageToolsPerRequest: number;
	readonly startTime?: number;
	readonly endTime?: number;
	readonly totalDurationMs?: number;
}

/**
 * Complete debug data for export/visualization
 */
export interface IChatDebugData {
	readonly exportTimestamp: number;
	readonly sessions: ISessionDebugData[];
	readonly aggregatedToolStats: IToolStats[];
	readonly recommendations: IInsightRecommendation[];
}

export interface ISessionDebugData {
	readonly sessionId: string;
	readonly insights: ISessionInsights;
	readonly requests: IRequestDebugData[];
	readonly toolInvocations: IToolInvocationRecord[];
}

export interface IRequestDebugData {
	readonly requestId: string;
	readonly timestamp: number;
	readonly message: string;
	readonly agentId?: string;
	readonly modelId?: string;
	readonly toolsSelected: string[];
	readonly toolsInvoked: string[];
	readonly responseTimeMs?: number;
	readonly totalTime?: number;
	readonly timeToFirstProgress?: number;
}

/**
 * AI-generated recommendation based on usage patterns
 */
export interface IInsightRecommendation {
	readonly type: 'auto-approve' | 'performance' | 'usage-pattern' | 'configuration';
	readonly toolId?: string;
	readonly title: string;
	readonly description: string;
	readonly confidence: number; // 0-1
	readonly actionable: boolean;
	readonly suggestedAction?: string;
}

export interface IChatToolInsightsService {
	readonly _serviceBrand: undefined;

	/**
	 * Event fired when tool insights data changes
	 */
	readonly onDidChangeInsights: Event<void>;

	/**
	 * Record a tool invocation
	 */
	recordToolInvocation(
		sessionId: string,
		requestId: string,
		toolInvocation: IChatToolInvocationSerialized,
		executionTimeMs?: number
	): void;

	/**
	 * Record tools that were selected/available for a request
	 */
	recordToolsSelected(sessionId: string, requestId: string, toolIds: string[]): void;

	/**
	 * Get statistics for a specific tool
	 */
	getToolStats(toolId: string): IToolStats | undefined;

	/**
	 * Get all tool statistics
	 */
	getAllToolStats(): IToolStats[];

	/**
	 * Get insights for a specific session
	 */
	getSessionInsights(sessionId: string): ISessionInsights | undefined;

	/**
	 * Get all session insights
	 */
	getAllSessionInsights(): ISessionInsights[];

	/**
	 * Get complete debug data for export
	 */
	getDebugData(): IChatDebugData;

	/**
	 * Generate recommendations based on usage patterns
	 */
	generateRecommendations(): IInsightRecommendation[];

	/**
	 * Clear all recorded insights
	 */
	clearInsights(): void;
}

export class ChatToolInsightsService extends Disposable implements IChatToolInsightsService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeInsights = this._register(new Emitter<void>());
	readonly onDidChangeInsights: Event<void> = this._onDidChangeInsights.event;

	private readonly toolInvocations: Map<string, IToolInvocationRecord[]> = new Map();
	private readonly toolsSelectedPerRequest: Map<string, string[]> = new Map();
	private readonly sessionData: Map<string, {
		startTime: number;
		requestCount: number;
		requests: IRequestDebugData[];
	}> = new Map();

	constructor() {
		super();
	}

	recordToolInvocation(
		sessionId: string,
		requestId: string,
		toolInvocation: IChatToolInvocationSerialized,
		executionTimeMs?: number
	): void {
		const record: IToolInvocationRecord = {
			toolId: toolInvocation.toolId,
			toolCallId: toolInvocation.toolCallId,
			sessionId,
			requestId,
			timestamp: Date.now(),
			isConfirmed: toolInvocation.isConfirmed?.type === 'allowed' || toolInvocation.isConfirmed?.type === 'autoConfirmed',
			isCompleted: toolInvocation.isComplete,
			wasDenied: toolInvocation.isConfirmed?.type === 'denied',
			wasSkipped: toolInvocation.isConfirmed?.type === 'skipped',
			executionTimeMs,
			source: toolInvocation.source,
			fromSubAgent: toolInvocation.fromSubAgent,
			invocationMessage: typeof toolInvocation.invocationMessage === 'string' ? toolInvocation.invocationMessage : undefined,
			pastTenseMessage: typeof toolInvocation.pastTenseMessage === 'string' ? toolInvocation.pastTenseMessage : undefined,
		};

		const sessionInvocations = this.toolInvocations.get(sessionId) || [];
		sessionInvocations.push(record);
		this.toolInvocations.set(sessionId, sessionInvocations);

		// Update session data
		if (!this.sessionData.has(sessionId)) {
			this.sessionData.set(sessionId, {
				startTime: Date.now(),
				requestCount: 0,
				requests: []
			});
		}

		this._onDidChangeInsights.fire();
	}

	recordToolsSelected(sessionId: string, requestId: string, toolIds: string[]): void {
		const key = `${sessionId}:${requestId}`;
		this.toolsSelectedPerRequest.set(key, toolIds);

		// Update session request count
		const session = this.sessionData.get(sessionId);
		if (session) {
			session.requestCount++;
		} else {
			this.sessionData.set(sessionId, {
				startTime: Date.now(),
				requestCount: 1,
				requests: []
			});
		}

		this._onDidChangeInsights.fire();
	}

	getToolStats(toolId: string): IToolStats | undefined {
		const allStats = this.getAllToolStats();
		return allStats.find(s => s.toolId === toolId);
	}

	getAllToolStats(): IToolStats[] {
		const statsMap = new Map<string, {
			invocations: IToolInvocationRecord[];
			source: string;
		}>();

		// Aggregate all invocations by tool
		for (const invocations of this.toolInvocations.values()) {
			for (const inv of invocations) {
				const existing = statsMap.get(inv.toolId) || { invocations: [], source: inv.source };
				existing.invocations.push(inv);
				statsMap.set(inv.toolId, existing);
			}
		}

		const stats: IToolStats[] = [];
		for (const [toolId, data] of statsMap) {
			const invocations = data.invocations;
			const successful = invocations.filter(i => i.isCompleted && i.isConfirmed);
			const denied = invocations.filter(i => i.wasDenied);
			const skipped = invocations.filter(i => i.wasSkipped);
			const withExecutionTime = invocations.filter(i => i.executionTimeMs !== undefined);
			const avgTime = withExecutionTime.length > 0
				? withExecutionTime.reduce((sum, i) => sum + (i.executionTimeMs || 0), 0) / withExecutionTime.length
				: 0;
			const confirmed = invocations.filter(i => i.isConfirmed);

			stats.push({
				toolId,
				totalInvocations: invocations.length,
				successfulInvocations: successful.length,
				deniedInvocations: denied.length,
				skippedInvocations: skipped.length,
				averageExecutionTimeMs: avgTime,
				confirmationRate: invocations.length > 0 ? confirmed.length / invocations.length : 0,
				lastUsed: invocations.length > 0 ? Math.max(...invocations.map(i => i.timestamp)) : undefined,
				source: data.source
			});
		}

		return stats.sort((a, b) => b.totalInvocations - a.totalInvocations);
	}

	getSessionInsights(sessionId: string): ISessionInsights | undefined {
		const invocations = this.toolInvocations.get(sessionId);
		const session = this.sessionData.get(sessionId);

		if (!session) {
			return undefined;
		}

		const uniqueTools = new Set(invocations?.map(i => i.toolId) || []);
		const uniqueRequests = new Set(invocations?.map(i => i.requestId) || []);
		const confirmed = invocations?.filter(i => i.isConfirmed) || [];

		// Calculate tools selected vs used
		let toolsSelectedCount = 0;
		for (const [key, tools] of this.toolsSelectedPerRequest) {
			if (key.startsWith(sessionId + ':')) {
				toolsSelectedCount += tools.length;
			}
		}

		const totalInvocations = invocations?.length || 0;
		const totalRequests = session.requestCount || uniqueRequests.size;

		return {
			sessionId,
			totalRequests,
			totalToolInvocations: totalInvocations,
			uniqueToolsUsed: uniqueTools.size,
			toolsSelectedCount,
			toolsActuallyUsedCount: totalInvocations,
			confirmationRate: totalInvocations > 0 ? confirmed.length / totalInvocations : 0,
			averageToolsPerRequest: totalRequests > 0 ? totalInvocations / totalRequests : 0,
			startTime: session.startTime,
			endTime: invocations && invocations.length > 0 ? Math.max(...invocations.map(i => i.timestamp)) : undefined,
			totalDurationMs: session.startTime && invocations && invocations.length > 0
				? Math.max(...invocations.map(i => i.timestamp)) - session.startTime
				: undefined
		};
	}

	getAllSessionInsights(): ISessionInsights[] {
		const insights: ISessionInsights[] = [];
		for (const sessionId of this.sessionData.keys()) {
			const insight = this.getSessionInsights(sessionId);
			if (insight) {
				insights.push(insight);
			}
		}
		return insights;
	}

	getDebugData(): IChatDebugData {
		const sessions: ISessionDebugData[] = [];

		for (const sessionId of this.sessionData.keys()) {
			const insights = this.getSessionInsights(sessionId);
			const invocations = this.toolInvocations.get(sessionId) || [];
			const session = this.sessionData.get(sessionId);

			if (insights) {
				sessions.push({
					sessionId,
					insights,
					requests: session?.requests || [],
					toolInvocations: invocations
				});
			}
		}

		return {
			exportTimestamp: Date.now(),
			sessions,
			aggregatedToolStats: this.getAllToolStats(),
			recommendations: this.generateRecommendations()
		};
	}

	generateRecommendations(): IInsightRecommendation[] {
		const recommendations: IInsightRecommendation[] = [];
		const toolStats = this.getAllToolStats();

		for (const stats of toolStats) {
			// High confirmation rate recommendation
			if (stats.totalInvocations >= 5 && stats.confirmationRate >= 0.95 && stats.deniedInvocations === 0) {
				recommendations.push({
					type: 'auto-approve',
					toolId: stats.toolId,
					title: `Consider auto-approving "${stats.toolId}"`,
					description: `You've approved this tool ${stats.successfulInvocations}/${stats.totalInvocations} times (${Math.round(stats.confirmationRate * 100)}%). Consider enabling auto-approval to speed up your workflow.`,
					confidence: Math.min(stats.confirmationRate, stats.totalInvocations / 20),
					actionable: true,
					suggestedAction: `Add "${stats.toolId}": true to chat.tools.autoApprove settings`
				});
			}

			// Performance warning
			if (stats.averageExecutionTimeMs > 5000 && stats.totalInvocations >= 3) {
				recommendations.push({
					type: 'performance',
					toolId: stats.toolId,
					title: `"${stats.toolId}" has slow execution times`,
					description: `Average execution time is ${Math.round(stats.averageExecutionTimeMs / 1000)}s. This may be impacting your chat experience.`,
					confidence: Math.min(1, stats.totalInvocations / 10),
					actionable: false
				});
			}

			// High denial rate
			if (stats.totalInvocations >= 5 && stats.deniedInvocations / stats.totalInvocations > 0.3) {
				recommendations.push({
					type: 'usage-pattern',
					toolId: stats.toolId,
					title: `High denial rate for "${stats.toolId}"`,
					description: `You've denied this tool ${stats.deniedInvocations}/${stats.totalInvocations} times (${Math.round((stats.deniedInvocations / stats.totalInvocations) * 100)}%). Consider if this tool is useful for your workflow.`,
					confidence: Math.min(1, stats.totalInvocations / 10),
					actionable: true,
					suggestedAction: `Review tool configuration or disable "${stats.toolId}" in tool settings`
				});
			}
		}

		// Sort by confidence
		return recommendations.sort((a, b) => b.confidence - a.confidence);
	}

	clearInsights(): void {
		this.toolInvocations.clear();
		this.toolsSelectedPerRequest.clear();
		this.sessionData.clear();
		this._onDidChangeInsights.fire();
	}
}
