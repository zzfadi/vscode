/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../../base/common/buffer.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { ServicesAccessor } from '../../../../../editor/browser/editorExtensions.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Categories } from '../../../../../platform/action/common/actionCommonCategories.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ChatContextKeys } from '../../common/chatContextKeys.js';
import { IChatService } from '../../common/chatService.js';
import { IChatWidgetService } from '../chat.js';
import { IChatDebugData, IChatToolInsightsService, IInsightRecommendation, IRequestDebugData, ISessionDebugData, IToolInvocationRecord, IToolStats } from '../../common/chatToolInsights.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { CHAT_DEBUG_VIEW_ID } from '../chatDebugViewPane.js';

const defaultFileName = 'chat-debug-report.html';

function generateHtmlReport(debugData: IChatDebugData, sessionExport: unknown): string {
	const escapeHtml = (str: string): string => {
		return str
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&#039;');
	};

	const formatTime = (ms: number): string => {
		if (ms < 1000) {
			return `${Math.round(ms)}ms`;
		}
		return `${(ms / 1000).toFixed(2)}s`;
	};

	const formatDate = (timestamp: number): string => {
		return new Date(timestamp).toLocaleString();
	};

	const getConfirmationBadge = (rate: number): string => {
		const percent = Math.round(rate * 100);
		const color = rate >= 0.9 ? '#22c55e' : rate >= 0.7 ? '#eab308' : '#ef4444';
		return `<span class="badge" style="background: ${color}">${percent}%</span>`;
	};

	const renderToolStats = (stats: IToolStats[]): string => {
		if (stats.length === 0) {
			return '<p class="muted">No tool usage recorded yet.</p>';
		}

		return `
			<table class="data-table">
				<thead>
					<tr>
						<th>Tool ID</th>
						<th>Source</th>
						<th>Total Invocations</th>
						<th>Successful</th>
						<th>Denied</th>
						<th>Skipped</th>
						<th>Confirmation Rate</th>
						<th>Avg Execution Time</th>
						<th>Last Used</th>
					</tr>
				</thead>
				<tbody>
					${stats.map(s => `
						<tr>
							<td><code>${escapeHtml(s.toolId)}</code></td>
							<td><span class="source-badge source-${s.source.toLowerCase()}">${escapeHtml(s.source)}</span></td>
							<td>${s.totalInvocations}</td>
							<td class="success">${s.successfulInvocations}</td>
							<td class="error">${s.deniedInvocations}</td>
							<td class="warning">${s.skippedInvocations}</td>
							<td>${getConfirmationBadge(s.confirmationRate)}</td>
							<td>${s.averageExecutionTimeMs > 0 ? formatTime(s.averageExecutionTimeMs) : '-'}</td>
							<td>${s.lastUsed ? formatDate(s.lastUsed) : '-'}</td>
						</tr>
					`).join('')}
				</tbody>
			</table>
		`;
	};

	const renderRecommendations = (recommendations: IInsightRecommendation[]): string => {
		if (recommendations.length === 0) {
			return '<p class="muted">No recommendations available. Use more tools to generate insights.</p>';
		}

		return `
			<div class="recommendations-list">
				${recommendations.map(r => `
					<div class="recommendation recommendation-${r.type}">
						<div class="recommendation-header">
							<span class="recommendation-type">${r.type}</span>
							<span class="confidence">Confidence: ${Math.round(r.confidence * 100)}%</span>
						</div>
						<h4>${escapeHtml(r.title)}</h4>
						<p>${escapeHtml(r.description)}</p>
						${r.suggestedAction ? `<div class="suggested-action"><strong>Suggested Action:</strong> <code>${escapeHtml(r.suggestedAction)}</code></div>` : ''}
					</div>
				`).join('')}
			</div>
		`;
	};

	const renderToolInvocationTimeline = (invocations: IToolInvocationRecord[]): string => {
		if (invocations.length === 0) {
			return '<p class="muted">No tool invocations in this session.</p>';
		}

		return `
			<div class="timeline">
				${invocations.map(inv => `
					<div class="timeline-item ${inv.isCompleted ? (inv.isConfirmed ? 'completed' : 'denied') : 'pending'}">
						<div class="timeline-marker"></div>
						<div class="timeline-content">
							<div class="timeline-header">
								<code>${escapeHtml(inv.toolId)}</code>
								<span class="timestamp">${formatDate(inv.timestamp)}</span>
							</div>
							<div class="timeline-details">
								${inv.invocationMessage ? `<p>${escapeHtml(inv.invocationMessage)}</p>` : ''}
								<div class="timeline-meta">
									<span class="source-badge source-${inv.source.toLowerCase()}">${inv.source}</span>
									${inv.isConfirmed ? '<span class="status-badge confirmed">Confirmed</span>' : ''}
									${inv.wasDenied ? '<span class="status-badge denied">Denied</span>' : ''}
									${inv.wasSkipped ? '<span class="status-badge skipped">Skipped</span>' : ''}
									${inv.executionTimeMs ? `<span class="exec-time">${formatTime(inv.executionTimeMs)}</span>` : ''}
									${inv.fromSubAgent ? '<span class="sub-agent-badge">Sub-agent</span>' : ''}
								</div>
							</div>
						</div>
					</div>
				`).join('')}
			</div>
		`;
	};

	const renderSessionSummary = (session: ISessionDebugData): string => {
		const insights = session.insights;
		return `
			<div class="session-card">
				<div class="session-header">
					<h3>Session: ${escapeHtml(session.sessionId.substring(0, 8))}...</h3>
					${insights.startTime ? `<span class="timestamp">${formatDate(insights.startTime)}</span>` : ''}
				</div>
				<div class="session-stats">
					<div class="stat">
						<span class="stat-value">${insights.totalRequests}</span>
						<span class="stat-label">Requests</span>
					</div>
					<div class="stat">
						<span class="stat-value">${insights.totalToolInvocations}</span>
						<span class="stat-label">Tool Invocations</span>
					</div>
					<div class="stat">
						<span class="stat-value">${insights.uniqueToolsUsed}</span>
						<span class="stat-label">Unique Tools</span>
					</div>
					<div class="stat">
						<span class="stat-value">${getConfirmationBadge(insights.confirmationRate)}</span>
						<span class="stat-label">Confirmation Rate</span>
					</div>
					<div class="stat">
						<span class="stat-value">${insights.averageToolsPerRequest.toFixed(1)}</span>
						<span class="stat-label">Avg Tools/Request</span>
					</div>
					${insights.totalDurationMs ? `
					<div class="stat">
						<span class="stat-value">${formatTime(insights.totalDurationMs)}</span>
						<span class="stat-label">Duration</span>
					</div>
					` : ''}
				</div>
				<details>
					<summary>Tool Invocation Timeline (${session.toolInvocations.length})</summary>
					${renderToolInvocationTimeline(session.toolInvocations)}
				</details>
			</div>
		`;
	};

	const renderToolsSelectedVsUsed = (debugData: IChatDebugData): string => {
		// Calculate aggregate data
		let totalSelected = 0;
		let totalUsed = 0;

		for (const session of debugData.sessions) {
			totalSelected += session.insights.toolsSelectedCount;
			totalUsed += session.insights.toolsActuallyUsedCount;
		}

		const utilizationRate = totalSelected > 0 ? (totalUsed / totalSelected) * 100 : 0;

		return `
			<div class="tools-comparison">
				<div class="comparison-chart">
					<div class="bar-container">
						<div class="bar selected" style="width: 100%">
							<span>Selected: ${totalSelected}</span>
						</div>
						<div class="bar used" style="width: ${totalSelected > 0 ? (totalUsed / totalSelected) * 100 : 0}%">
							<span>Used: ${totalUsed}</span>
						</div>
					</div>
					<div class="utilization-rate">
						Tool Utilization Rate: <strong>${utilizationRate.toFixed(1)}%</strong>
					</div>
				</div>
			</div>
		`;
	};

	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>Chat Debug Report - ${formatDate(debugData.exportTimestamp)}</title>
	<style>
		:root {
			--bg-primary: #1e1e1e;
			--bg-secondary: #252526;
			--bg-tertiary: #2d2d2d;
			--text-primary: #cccccc;
			--text-secondary: #969696;
			--text-muted: #6e6e6e;
			--accent-blue: #0078d4;
			--accent-green: #22c55e;
			--accent-yellow: #eab308;
			--accent-red: #ef4444;
			--accent-purple: #a855f7;
			--border-color: #3c3c3c;
		}

		* {
			box-sizing: border-box;
			margin: 0;
			padding: 0;
		}

		body {
			font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
			background: var(--bg-primary);
			color: var(--text-primary);
			line-height: 1.6;
			padding: 2rem;
		}

		.container {
			max-width: 1400px;
			margin: 0 auto;
		}

		header {
			margin-bottom: 2rem;
			padding-bottom: 1rem;
			border-bottom: 1px solid var(--border-color);
		}

		h1 {
			font-size: 1.8rem;
			font-weight: 600;
			margin-bottom: 0.5rem;
		}

		h2 {
			font-size: 1.4rem;
			font-weight: 600;
			margin: 2rem 0 1rem;
			color: var(--text-primary);
		}

		h3 {
			font-size: 1.1rem;
			font-weight: 500;
		}

		h4 {
			font-size: 1rem;
			font-weight: 500;
			margin-bottom: 0.5rem;
		}

		.subtitle {
			color: var(--text-secondary);
			font-size: 0.9rem;
		}

		.muted {
			color: var(--text-muted);
			font-style: italic;
		}

		/* Cards and Sections */
		section {
			background: var(--bg-secondary);
			border-radius: 8px;
			padding: 1.5rem;
			margin-bottom: 1.5rem;
			border: 1px solid var(--border-color);
		}

		/* Data Tables */
		.data-table {
			width: 100%;
			border-collapse: collapse;
			font-size: 0.9rem;
		}

		.data-table th,
		.data-table td {
			padding: 0.75rem;
			text-align: left;
			border-bottom: 1px solid var(--border-color);
		}

		.data-table th {
			background: var(--bg-tertiary);
			font-weight: 500;
			color: var(--text-secondary);
			font-size: 0.8rem;
			text-transform: uppercase;
			letter-spacing: 0.5px;
		}

		.data-table tr:hover {
			background: var(--bg-tertiary);
		}

		.data-table .success { color: var(--accent-green); }
		.data-table .error { color: var(--accent-red); }
		.data-table .warning { color: var(--accent-yellow); }

		/* Badges */
		.badge {
			display: inline-block;
			padding: 0.25rem 0.5rem;
			border-radius: 4px;
			font-size: 0.8rem;
			font-weight: 500;
			color: white;
		}

		.source-badge {
			display: inline-block;
			padding: 0.15rem 0.4rem;
			border-radius: 3px;
			font-size: 0.75rem;
			font-weight: 500;
			text-transform: uppercase;
		}

		.source-internal { background: var(--accent-blue); color: white; }
		.source-extension { background: var(--accent-purple); color: white; }
		.source-mcp { background: var(--accent-green); color: white; }
		.source-user { background: var(--accent-yellow); color: black; }

		.status-badge {
			padding: 0.15rem 0.4rem;
			border-radius: 3px;
			font-size: 0.75rem;
			font-weight: 500;
		}

		.status-badge.confirmed { background: rgba(34, 197, 94, 0.2); color: var(--accent-green); }
		.status-badge.denied { background: rgba(239, 68, 68, 0.2); color: var(--accent-red); }
		.status-badge.skipped { background: rgba(234, 179, 8, 0.2); color: var(--accent-yellow); }

		.sub-agent-badge {
			background: rgba(168, 85, 247, 0.2);
			color: var(--accent-purple);
			padding: 0.15rem 0.4rem;
			border-radius: 3px;
			font-size: 0.75rem;
		}

		.exec-time {
			color: var(--text-secondary);
			font-size: 0.8rem;
		}

		/* Session Cards */
		.session-card {
			background: var(--bg-tertiary);
			border-radius: 6px;
			padding: 1rem;
			margin-bottom: 1rem;
			border: 1px solid var(--border-color);
		}

		.session-header {
			display: flex;
			justify-content: space-between;
			align-items: center;
			margin-bottom: 1rem;
		}

		.session-stats {
			display: flex;
			gap: 1.5rem;
			flex-wrap: wrap;
			margin-bottom: 1rem;
		}

		.stat {
			text-align: center;
		}

		.stat-value {
			display: block;
			font-size: 1.5rem;
			font-weight: 600;
			color: var(--accent-blue);
		}

		.stat-label {
			font-size: 0.75rem;
			color: var(--text-secondary);
			text-transform: uppercase;
		}

		/* Timeline */
		.timeline {
			position: relative;
			padding-left: 2rem;
		}

		.timeline::before {
			content: '';
			position: absolute;
			left: 0.5rem;
			top: 0;
			bottom: 0;
			width: 2px;
			background: var(--border-color);
		}

		.timeline-item {
			position: relative;
			margin-bottom: 1rem;
		}

		.timeline-marker {
			position: absolute;
			left: -1.5rem;
			top: 0.25rem;
			width: 12px;
			height: 12px;
			border-radius: 50%;
			background: var(--bg-tertiary);
			border: 2px solid var(--border-color);
		}

		.timeline-item.completed .timeline-marker { border-color: var(--accent-green); background: var(--accent-green); }
		.timeline-item.denied .timeline-marker { border-color: var(--accent-red); background: var(--accent-red); }
		.timeline-item.pending .timeline-marker { border-color: var(--accent-yellow); }

		.timeline-content {
			background: var(--bg-secondary);
			padding: 0.75rem;
			border-radius: 4px;
			border: 1px solid var(--border-color);
		}

		.timeline-header {
			display: flex;
			justify-content: space-between;
			margin-bottom: 0.5rem;
		}

		.timeline-meta {
			display: flex;
			gap: 0.5rem;
			flex-wrap: wrap;
			margin-top: 0.5rem;
		}

		.timestamp {
			font-size: 0.8rem;
			color: var(--text-muted);
		}

		/* Recommendations */
		.recommendations-list {
			display: flex;
			flex-direction: column;
			gap: 1rem;
		}

		.recommendation {
			background: var(--bg-tertiary);
			border-radius: 6px;
			padding: 1rem;
			border-left: 4px solid var(--accent-blue);
		}

		.recommendation-auto-approve { border-left-color: var(--accent-green); }
		.recommendation-performance { border-left-color: var(--accent-yellow); }
		.recommendation-usage-pattern { border-left-color: var(--accent-purple); }
		.recommendation-configuration { border-left-color: var(--accent-blue); }

		.recommendation-header {
			display: flex;
			justify-content: space-between;
			margin-bottom: 0.5rem;
		}

		.recommendation-type {
			font-size: 0.75rem;
			text-transform: uppercase;
			color: var(--text-secondary);
			font-weight: 500;
		}

		.confidence {
			font-size: 0.75rem;
			color: var(--text-muted);
		}

		.suggested-action {
			margin-top: 0.75rem;
			padding: 0.5rem;
			background: var(--bg-secondary);
			border-radius: 4px;
			font-size: 0.9rem;
		}

		/* Tools Comparison */
		.tools-comparison {
			margin: 1rem 0;
		}

		.bar-container {
			position: relative;
			height: 40px;
			background: var(--bg-tertiary);
			border-radius: 4px;
			overflow: hidden;
		}

		.bar {
			position: absolute;
			height: 100%;
			display: flex;
			align-items: center;
			padding: 0 1rem;
			font-size: 0.9rem;
			font-weight: 500;
		}

		.bar.selected {
			background: rgba(0, 120, 212, 0.3);
			color: var(--accent-blue);
		}

		.bar.used {
			background: var(--accent-green);
			color: white;
		}

		.utilization-rate {
			margin-top: 0.5rem;
			text-align: center;
			color: var(--text-secondary);
		}

		/* Details/Summary */
		details {
			margin-top: 1rem;
		}

		summary {
			cursor: pointer;
			padding: 0.5rem;
			background: var(--bg-secondary);
			border-radius: 4px;
			font-weight: 500;
		}

		summary:hover {
			background: var(--bg-tertiary);
		}

		details[open] summary {
			margin-bottom: 1rem;
		}

		/* Code */
		code {
			font-family: 'SF Mono', 'Fira Code', Consolas, monospace;
			background: var(--bg-tertiary);
			padding: 0.1rem 0.4rem;
			border-radius: 3px;
			font-size: 0.9em;
		}

		/* Tabs */
		.tabs {
			display: flex;
			gap: 0;
			margin-bottom: 1rem;
			border-bottom: 1px solid var(--border-color);
		}

		.tab {
			padding: 0.75rem 1.5rem;
			cursor: pointer;
			border: none;
			background: none;
			color: var(--text-secondary);
			font-size: 0.9rem;
			border-bottom: 2px solid transparent;
			transition: all 0.2s;
		}

		.tab:hover {
			color: var(--text-primary);
		}

		.tab.active {
			color: var(--accent-blue);
			border-bottom-color: var(--accent-blue);
		}

		.tab-content {
			display: none;
		}

		.tab-content.active {
			display: block;
		}

		/* Raw Data */
		.raw-data {
			background: var(--bg-tertiary);
			padding: 1rem;
			border-radius: 4px;
			overflow-x: auto;
			max-height: 500px;
			font-size: 0.85rem;
		}

		pre {
			margin: 0;
			white-space: pre-wrap;
			word-break: break-word;
		}
	</style>
</head>
<body>
	<div class="container">
		<header>
			<h1>🔍 Chat Debug Report</h1>
			<p class="subtitle">Generated on ${formatDate(debugData.exportTimestamp)}</p>
		</header>

		<div class="tabs">
			<button class="tab active" onclick="showTab('overview')">Overview</button>
			<button class="tab" onclick="showTab('tools')">Tool Analytics</button>
			<button class="tab" onclick="showTab('sessions')">Sessions</button>
			<button class="tab" onclick="showTab('recommendations')">Recommendations</button>
			<button class="tab" onclick="showTab('raw')">Raw Data</button>
		</div>

		<div id="overview" class="tab-content active">
			<section>
				<h2>📊 Quick Stats</h2>
				<div class="session-stats">
					<div class="stat">
						<span class="stat-value">${debugData.sessions.length}</span>
						<span class="stat-label">Sessions</span>
					</div>
					<div class="stat">
						<span class="stat-value">${debugData.sessions.reduce((sum, s) => sum + s.insights.totalRequests, 0)}</span>
						<span class="stat-label">Total Requests</span>
					</div>
					<div class="stat">
						<span class="stat-value">${debugData.sessions.reduce((sum, s) => sum + s.insights.totalToolInvocations, 0)}</span>
						<span class="stat-label">Tool Invocations</span>
					</div>
					<div class="stat">
						<span class="stat-value">${debugData.aggregatedToolStats.length}</span>
						<span class="stat-label">Unique Tools</span>
					</div>
					<div class="stat">
						<span class="stat-value">${debugData.recommendations.length}</span>
						<span class="stat-label">Recommendations</span>
					</div>
				</div>
			</section>

			<section>
				<h2>⚙️ Tools Selected vs Used</h2>
				${renderToolsSelectedVsUsed(debugData)}
			</section>
		</div>

		<div id="tools" class="tab-content">
			<section>
				<h2>🔧 Tool Usage Statistics</h2>
				${renderToolStats(debugData.aggregatedToolStats)}
			</section>
		</div>

		<div id="sessions" class="tab-content">
			<section>
				<h2>📝 Session Details</h2>
				${debugData.sessions.length > 0
					? debugData.sessions.map(s => renderSessionSummary(s)).join('')
					: '<p class="muted">No sessions recorded yet.</p>'
				}
			</section>
		</div>

		<div id="recommendations" class="tab-content">
			<section>
				<h2>💡 AI-Generated Recommendations</h2>
				<p class="subtitle" style="margin-bottom: 1rem;">Based on your tool usage patterns, here are some suggestions to improve your workflow:</p>
				${renderRecommendations(debugData.recommendations)}
			</section>
		</div>

		<div id="raw" class="tab-content">
			<section>
				<h2>📄 Raw Debug Data</h2>
				<details>
					<summary>Tool Insights Data (JSON)</summary>
					<div class="raw-data">
						<pre><code>${escapeHtml(JSON.stringify(debugData, null, 2))}</code></pre>
					</div>
				</details>
				<details style="margin-top: 1rem;">
					<summary>Chat Session Export (JSON)</summary>
					<div class="raw-data">
						<pre><code>${escapeHtml(JSON.stringify(sessionExport, null, 2))}</code></pre>
					</div>
				</details>
			</section>
		</div>
	</div>

	<script>
		function showTab(tabId) {
			// Hide all tabs
			document.querySelectorAll('.tab-content').forEach(el => el.classList.remove('active'));
			document.querySelectorAll('.tab').forEach(el => el.classList.remove('active'));

			// Show selected tab
			document.getElementById(tabId).classList.add('active');
			document.querySelector(\`[onclick="showTab('\${tabId}')"]\`).classList.add('active');
		}
	</script>
</body>
</html>`;
}

export function registerChatDebugVisualizationActions() {
	registerAction2(ExportChatDebugReportAction);
	registerAction2(ShowChatDebugViewAction);
}

class ShowChatDebugViewAction extends Action2 {
	static readonly ID = 'workbench.action.chat.showDebugView';

	constructor() {
		super({
			id: ShowChatDebugViewAction.ID,
			title: localize2('chat.showDebugView.label', "Show Chat Debug View"),
			category: Categories.Developer,
			f1: true,
			precondition: ChatContextKeys.enabled
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const viewsService = accessor.get(IViewsService);
		await viewsService.openView(CHAT_DEBUG_VIEW_ID, true);
	}
}

class ExportChatDebugReportAction extends Action2 {
	static readonly ID = 'workbench.action.chat.exportDebugReport';

	constructor() {
		super({
			id: ExportChatDebugReportAction.ID,
			title: localize2('chat.exportDebugReport.label', "Export Chat Debug Report..."),
			category: Categories.Developer,
			f1: true,
			precondition: ChatContextKeys.enabled
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const widgetService = accessor.get(IChatWidgetService);
		const fileDialogService = accessor.get(IFileDialogService);
		const fileService = accessor.get(IFileService);
		const chatService = accessor.get(IChatService);
		const toolInsightsService = accessor.get(IChatToolInsightsService);

		const widget = widgetService.lastFocusedWidget;

		// Get chat session export data (if available)
		let sessionExport: unknown = null;
		if (widget?.viewModel) {
			const model = chatService.getSession(widget.viewModel.sessionResource);
			if (model) {
				sessionExport = model.toExport();
			}
		}

		// Get debug data from insights service
		const debugData = toolInsightsService.getDebugData();

		// Generate HTML report
		const htmlContent = generateHtmlReport(debugData, sessionExport);

		// Show save dialog
		const defaultUri = joinPath(await fileDialogService.defaultFilePath(), defaultFileName);
		const result = await fileDialogService.showSaveDialog({
			defaultUri,
			filters: [{ name: localize('chat.debugReport.label', "HTML Report"), extensions: ['html'] }]
		});

		if (!result) {
			return;
		}

		// Write the HTML file
		const content = VSBuffer.fromString(htmlContent);
		await fileService.writeFile(result, content);
	}
}
