/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatDebugViewPane.css';
import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { IListAccessibilityProvider } from '../../../../base/browser/ui/list/listWidget.js';
import { ITreeNode, ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IChatToolInsightsService, IToolStats } from '../common/chatToolInsights.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
import { FuzzyScore } from '../../../../base/common/filters.js';

export const CHAT_DEBUG_VIEW_ID = 'workbench.view.chatDebug';

type ToolInsightTreeElement = IToolStatsTreeElement | IInsightsCategoryElement;

interface IToolStatsTreeElement {
	type: 'toolStats';
	stats: IToolStats;
}

interface IInsightsCategoryElement {
	type: 'category';
	id: string;
	label: string;
	icon: ThemeIcon;
	children?: ToolInsightTreeElement[];
}

class ToolInsightsDelegate implements IListVirtualDelegate<ToolInsightTreeElement> {
	getHeight(element: ToolInsightTreeElement): number {
		return element.type === 'category' ? 28 : 60;
	}

	getTemplateId(element: ToolInsightTreeElement): string {
		return element.type;
	}
}

interface ICategoryTemplate {
	container: HTMLElement;
	icon: HTMLElement;
	label: HTMLElement;
	count: HTMLElement;
}

interface IToolStatsTemplate {
	container: HTMLElement;
	header: HTMLElement;
	toolId: HTMLElement;
	source: HTMLElement;
	statsRow: HTMLElement;
	invocations: HTMLElement;
	confirmRate: HTMLElement;
	avgTime: HTMLElement;
	progressBar: HTMLElement;
}

class CategoryRenderer implements ITreeRenderer<IInsightsCategoryElement, FuzzyScore, ICategoryTemplate> {
	static readonly TEMPLATE_ID = 'category';
	readonly templateId = CategoryRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): ICategoryTemplate {
		const element = append(container, $('.chat-debug-category'));
		const icon = append(element, $('.category-icon'));
		const label = append(element, $('.category-label'));
		const count = append(element, $('.category-count'));
		return { container: element, icon, label, count };
	}

	renderElement(node: ITreeNode<IInsightsCategoryElement, FuzzyScore>, _index: number, template: ICategoryTemplate): void {
		const element = node.element;
		template.icon.className = 'category-icon ' + ThemeIcon.asClassName(element.icon);
		template.label.textContent = element.label;
		template.count.textContent = element.children ? `(${element.children.length})` : '';
	}

	disposeTemplate(_template: ICategoryTemplate): void {
		// Nothing to dispose
	}
}

class ToolStatsRenderer implements ITreeRenderer<IToolStatsTreeElement, FuzzyScore, IToolStatsTemplate> {
	static readonly TEMPLATE_ID = 'toolStats';
	readonly templateId = ToolStatsRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IToolStatsTemplate {
		const element = append(container, $('.chat-debug-tool-stats'));

		const header = append(element, $('.tool-header'));
		const toolId = append(header, $('code.tool-id'));
		const source = append(header, $('.tool-source'));

		const statsRow = append(element, $('.tool-stats-row'));
		const invocations = append(statsRow, $('.stat-item.invocations'));
		const confirmRate = append(statsRow, $('.stat-item.confirm-rate'));
		const avgTime = append(statsRow, $('.stat-item.avg-time'));

		const progressBar = append(element, $('.progress-bar-container'));

		return { container: element, header, toolId, source, statsRow, invocations, confirmRate, avgTime, progressBar };
	}

	renderElement(node: ITreeNode<IToolStatsTreeElement, FuzzyScore>, _index: number, template: IToolStatsTemplate): void {
		const stats = node.element.stats;

		template.toolId.textContent = stats.toolId;
		template.source.textContent = stats.source;
		template.source.className = `tool-source source-${stats.source.toLowerCase()}`;

		template.invocations.innerHTML = `
			<span class="stat-value">${stats.totalInvocations}</span>
			<span class="stat-label">invocations</span>
		`;

		const confirmPercent = Math.round(stats.confirmationRate * 100);
		template.confirmRate.innerHTML = `
			<span class="stat-value ${confirmPercent >= 90 ? 'good' : confirmPercent >= 70 ? 'warning' : 'bad'}">${confirmPercent}%</span>
			<span class="stat-label">confirmed</span>
		`;

		const avgTimeMs = stats.averageExecutionTimeMs;
		const timeStr = avgTimeMs > 0 ? (avgTimeMs < 1000 ? `${Math.round(avgTimeMs)}ms` : `${(avgTimeMs / 1000).toFixed(1)}s`) : '-';
		template.avgTime.innerHTML = `
			<span class="stat-value">${timeStr}</span>
			<span class="stat-label">avg time</span>
		`;

		// Progress bar showing success vs denied vs skipped
		const successWidth = (stats.successfulInvocations / stats.totalInvocations) * 100;
		const deniedWidth = (stats.deniedInvocations / stats.totalInvocations) * 100;
		const skippedWidth = (stats.skippedInvocations / stats.totalInvocations) * 100;

		template.progressBar.innerHTML = `
			<div class="progress-bar">
				<div class="progress-segment success" style="width: ${successWidth}%"></div>
				<div class="progress-segment denied" style="width: ${deniedWidth}%"></div>
				<div class="progress-segment skipped" style="width: ${skippedWidth}%"></div>
			</div>
			<div class="progress-legend">
				<span class="legend-item success">✓ ${stats.successfulInvocations}</span>
				<span class="legend-item denied">✗ ${stats.deniedInvocations}</span>
				<span class="legend-item skipped">⊘ ${stats.skippedInvocations}</span>
			</div>
		`;
	}

	disposeTemplate(_template: IToolStatsTemplate): void {
		// Nothing to dispose
	}
}

class ToolInsightsAccessibilityProvider implements IListAccessibilityProvider<ToolInsightTreeElement> {
	getWidgetAriaLabel(): string {
		return localize('chatDebug.toolInsights', "Chat Tool Insights");
	}

	getAriaLabel(element: ToolInsightTreeElement): string | null {
		if (element.type === 'category') {
			return element.label;
		} else {
			const stats = element.stats;
			return `${stats.toolId}: ${stats.totalInvocations} invocations, ${Math.round(stats.confirmationRate * 100)}% confirmed`;
		}
	}
}

export class ChatDebugViewPane extends ViewPane {

	private container: HTMLElement | undefined;
	private summaryContainer: HTMLElement | undefined;
	private tree: WorkbenchObjectTree<ToolInsightTreeElement, FuzzyScore> | undefined;
	private treeContainer: HTMLElement | undefined;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IChatToolInsightsService private readonly toolInsightsService: IChatToolInsightsService
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);

		this._register(this.toolInsightsService.onDidChangeInsights(() => this.refresh()));
	}

	protected override renderBody(parent: HTMLElement): void {
		super.renderBody(parent);

		this.container = append(parent, $('.chat-debug-view-pane'));

		// Summary section
		this.summaryContainer = append(this.container, $('.chat-debug-summary'));
		this.renderSummary();

		// Tree container
		this.treeContainer = append(this.container, $('.chat-debug-tree'));
		this.createTree();

		this.refresh();
	}

	private renderSummary(): void {
		if (!this.summaryContainer) {
			return;
		}

		clearNode(this.summaryContainer);

		const allStats = this.toolInsightsService.getAllToolStats();
		const allSessions = this.toolInsightsService.getAllSessionInsights();

		const totalInvocations = allStats.reduce((sum, s) => sum + s.totalInvocations, 0);
		const totalSuccessful = allStats.reduce((sum, s) => sum + s.successfulInvocations, 0);
		const totalDenied = allStats.reduce((sum, s) => sum + s.deniedInvocations, 0);
		const overallConfirmRate = totalInvocations > 0 ? totalSuccessful / totalInvocations : 0;

		const summaryStats = append(this.summaryContainer, $('.summary-stats'));

		const createStatCard = (value: string, label: string, className?: string) => {
			const card = append(summaryStats, $('.stat-card'));
			const valueEl = append(card, $('span.stat-value'));
			valueEl.textContent = value;
			if (className) {
				valueEl.classList.add(className);
			}
			const labelEl = append(card, $('span.stat-label'));
			labelEl.textContent = label;
		};

		createStatCard(allSessions.length.toString(), 'Sessions');
		createStatCard(allStats.length.toString(), 'Unique Tools');
		createStatCard(totalInvocations.toString(), 'Invocations');
		createStatCard(`${Math.round(overallConfirmRate * 100)}%`, 'Confirm Rate',
			overallConfirmRate >= 0.9 ? 'good' : overallConfirmRate >= 0.7 ? 'warning' : 'bad');

		// Quick insights
		const recommendations = this.toolInsightsService.generateRecommendations();
		if (recommendations.length > 0) {
			const insightsSection = append(this.summaryContainer, $('.quick-insights'));
			const insightsHeader = append(insightsSection, $('h4'));
			insightsHeader.textContent = `💡 ${recommendations.length} Recommendation${recommendations.length > 1 ? 's' : ''}`;

			const topRecommendation = recommendations[0];
			const recItem = append(insightsSection, $('.recommendation-preview'));
			recItem.innerHTML = `
				<span class="rec-type">${topRecommendation.type}</span>
				<span class="rec-title">${topRecommendation.title}</span>
			`;
		}
	}

	private createTree(): void {
		if (!this.treeContainer) {
			return;
		}

		const renderers = [
			this.instantiationService.createInstance(CategoryRenderer),
			this.instantiationService.createInstance(ToolStatsRenderer)
		];

		this.tree = this._register(this.instantiationService.createInstance(
			WorkbenchObjectTree<ToolInsightTreeElement, FuzzyScore>,
			'ChatDebugTree',
			this.treeContainer,
			new ToolInsightsDelegate(),
			renderers,
			{
				accessibilityProvider: new ToolInsightsAccessibilityProvider(),
				identityProvider: {
					getId: (element: ToolInsightTreeElement) => {
						if (element.type === 'category') {
							return `category:${element.id}`;
						} else {
							return `tool:${element.stats.toolId}`;
						}
					}
				}
			}
		));
	}

	private refresh(): void {
		this.renderSummary();

		if (!this.tree) {
			return;
		}

		const allStats = this.toolInsightsService.getAllToolStats();

		// Group tools by source
		const bySource = new Map<string, IToolStats[]>();
		for (const stats of allStats) {
			const source = stats.source || 'unknown';
			const existing = bySource.get(source) || [];
			existing.push(stats);
			bySource.set(source, existing);
		}

		const categories: IInsightsCategoryElement[] = [];

		// Internal tools
		const internalTools = bySource.get('Internal') || [];
		if (internalTools.length > 0) {
			categories.push({
				type: 'category',
				id: 'internal',
				label: 'Built-in Tools',
				icon: Codicon.tools,
				children: internalTools.map(s => ({ type: 'toolStats' as const, stats: s }))
			});
		}

		// Extension tools
		const extensionTools = bySource.get('Extension') || [];
		if (extensionTools.length > 0) {
			categories.push({
				type: 'category',
				id: 'extension',
				label: 'Extension Tools',
				icon: Codicon.extensions,
				children: extensionTools.map(s => ({ type: 'toolStats' as const, stats: s }))
			});
		}

		// MCP tools
		const mcpTools = bySource.get('Mcp') || [];
		if (mcpTools.length > 0) {
			categories.push({
				type: 'category',
				id: 'mcp',
				label: 'MCP Tools',
				icon: Codicon.server,
				children: mcpTools.map(s => ({ type: 'toolStats' as const, stats: s }))
			});
		}

		// User tools
		const userTools = bySource.get('User') || [];
		if (userTools.length > 0) {
			categories.push({
				type: 'category',
				id: 'user',
				label: 'User Tools',
				icon: Codicon.account,
				children: userTools.map(s => ({ type: 'toolStats' as const, stats: s }))
			});
		}

		// Other/unknown tools
		for (const [source, tools] of bySource) {
			if (!['Internal', 'Extension', 'Mcp', 'User'].includes(source) && tools.length > 0) {
				categories.push({
					type: 'category',
					id: source.toLowerCase(),
					label: `${source} Tools`,
					icon: Codicon.question,
					children: tools.map(s => ({ type: 'toolStats' as const, stats: s }))
				});
			}
		}

		this.tree.setChildren(null, categories.map(cat => ({
			element: cat,
			collapsible: true,
			collapsed: false,
			children: cat.children?.map(child => ({
				element: child,
				collapsible: false
			}))
		})));
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);

		if (this.tree && this.treeContainer && this.summaryContainer) {
			const summaryHeight = this.summaryContainer.offsetHeight;
			const treeHeight = height - summaryHeight;
			this.treeContainer.style.height = `${treeHeight}px`;
			this.tree.layout(treeHeight, width);
		}
	}
}
