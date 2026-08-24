import { state } from '../../core/stateStore.js';
import { CATEGORIES } from '../../config/constants.js';
import { escapeHTML } from '../domUtils.js';
import { showConfirmModal } from '../notificationsUI.js';
import { clearLifetimeHistory, describeActivity, loadLifetimeHistory } from '../../services/historyService.js';
import { getCloudRoomSyncHealth } from '../../services/dbService.js';
import {
    ANALYTICS_RANGES,
    buildAnalyticsCsv,
    buildAnalyticsModel,
    normalizeAnalyticsRecords
} from './analyticsData.js';

const CHART_COLORS = ['#5146e5', '#087a5b', '#f59e0b', '#5e7594', '#0891b2', '#dc2626', '#8b5cf6', '#db2777'];
const chartInstances = new Set();
let renderSequence = 0;
let chartConstructorPromise = null;

function loadChartConstructor() {
    if (!chartConstructorPromise) {
        // Keep charts off the initial bundle and share one loader across rerenders.
        chartConstructorPromise = import('chart.js/auto')
            .then(module => module.default || module.Chart)
            .catch(error => {
                chartConstructorPromise = null;
                throw error;
            });
    }
    return chartConstructorPromise;
}

function destroyCharts() {
    chartInstances.forEach(chart => chart.destroy());
    chartInstances.clear();
}

export function renderAnalytics() {
    // The sequence identifies this route instance across asynchronous history loads.
    renderSequence += 1;
    destroyCharts();

    const container = document.createElement('section');
    container.className = 'app-page fade-in';
    container.dataset.analyticsView = String(renderSequence);
    container.innerHTML = `
        <header class="page-header">
            <div class="min-w-0">
                <p class="eyebrow"><span class="material-symbols-outlined text-[16px]" aria-hidden="true">monitoring</span> Shopping intelligence</p>
                <h2 class="page-title">Analytics</h2>
                <p class="page-subtitle max-w-2xl">See what gets bought, when shopping happens, and how your household contributes.</p>
            </div>
            <div class="flex items-center gap-2 self-start shrink-0">
                <span data-analytics-source class="status-pill bg-secondary-container text-on-secondary-fixed-variant">
                    <span class="status-dot bg-secondary" aria-hidden="true"></span>
                    <span data-analytics-source-label>Shopping history</span>
                </span>
                <button type="button" data-analytics-refresh class="btn-secondary !w-11 !h-11 !p-0 !rounded-xl" aria-label="Refresh analytics" title="Refresh analytics">
                    <span class="material-symbols-outlined text-[20px]" aria-hidden="true">refresh</span>
                </button>
                <button type="button" data-clear-lifetime-history class="btn-quiet !w-11 !h-11 !p-0 !rounded-xl text-error" aria-label="Clear lifetime analytics and activity" title="Clear lifetime history">
                    <span class="material-symbols-outlined text-[20px]" aria-hidden="true">delete</span>
                </button>
            </div>
        </header>
        <div data-analytics-content class="mt-5 sm:mt-6" aria-live="polite">${renderLoadingState()}</div>
    `;

    const sequence = renderSequence;
    const handleLiveHistory = () => {
        // Cloud/local sync can emit bursts; render the settled history once.
        clearTimeout(container._liveHistoryTimer);
        container._liveHistoryTimer = setTimeout(() => renderCurrentLifetimeState(container), 120);
    };
    const handleRoomSyncHealth = event => {
        updateAnalyticsSourceStatus(container, event.detail);
    };
    window.addEventListener('lifetime-history-updated', handleLiveHistory);
    window.addEventListener('room-sync-health-changed', handleRoomSyncHealth);
    window.addEventListener('hashchange', () => {
        // Global listeners and Chart canvases must not retain an unmounted route.
        if (Number(container.dataset.analyticsView) === sequence) {
            clearTimeout(container._analyticsItemFilterTimer);
            clearTimeout(container._liveHistoryTimer);
            window.removeEventListener('lifetime-history-updated', handleLiveHistory);
            window.removeEventListener('room-sync-health-changed', handleRoomSyncHealth);
            destroyCharts();
        }
    }, { once: true });
    container.querySelector('[data-analytics-refresh]').addEventListener('click', () => {
        loadAnalyticsData(container, sequence, true);
    });
    container.querySelector('[data-clear-lifetime-history]').addEventListener('click', () => {
        const sharedRoom = state.syncMode === 'CLOUD' || state.localSharingActive;
        if (sharedRoom && !state.isAdmin) {
            clearLifetimeHistory();
            return;
        }
        showConfirmModal(
            'Clear lifetime room history?',
            'This permanently deletes all saved purchase analytics and the complete member activity log. Current cart items are not changed.',
            async () => {
                const cleared = await clearLifetimeHistory();
                if (cleared) loadAnalyticsData(container, sequence, true);
            },
            null,
            { confirmLabel: 'Clear forever', destructive: true }
        );
    });
    queueMicrotask(() => loadAnalyticsData(container, sequence));
    return container;
}

function updateAnalyticsSourceStatus(container, health = getCloudRoomSyncHealth()) {
    const source = container?.querySelector('[data-analytics-source]');
    const sourceLabel = container?.querySelector('[data-analytics-source-label]');
    const dot = source?.querySelector('.status-dot');
    const usesCloudHistory = state.syncMode === 'CLOUD' && Boolean(state.currentCloudRoomId);
    if (!sourceLabel) return;
    if (!usesCloudHistory) {
        sourceLabel.textContent = state.syncMode === 'LOCAL'
            ? 'Lifetime nearby history'
            : 'Lifetime device history';
    } else {
        sourceLabel.textContent = health?.healthy
            ? 'Room history · Live'
            : 'Room history · Reconnecting';
    }
    source?.classList.toggle('bg-secondary-container', !usesCloudHistory || Boolean(health?.healthy));
    source?.classList.toggle('text-on-secondary-fixed-variant', !usesCloudHistory || Boolean(health?.healthy));
    source?.classList.toggle('bg-tertiary-fixed', usesCloudHistory && !health?.healthy);
    source?.classList.toggle('text-on-tertiary-fixed', usesCloudHistory && !health?.healthy);
    dot?.classList.toggle('bg-secondary', !usesCloudHistory || Boolean(health?.healthy));
    dot?.classList.toggle('bg-amber-500', usesCloudHistory && !health?.healthy);
}

function renderCurrentLifetimeState(container) {
    if (!container.isConnected) return;
    const content = container.querySelector('[data-analytics-content]');
    if (!content) return;
    const records = normalizeAnalyticsRecords(state.analyticsRecords || [], CATEGORIES);
    container._activityRecords = [...(state.activityRecords || [])];
    if (!records.length) {
        content.innerHTML = `${renderNoDataState(false)}${renderLifetimeActivityLog(container._activityRecords)}`;
        revealRequestedLifetimeActivity(content);
        return;
    }
    container._analyticsRecords = records;
    renderDashboard(container, records, container._analyticsSelectedRange || '30d');
}

function renderLoadingState() {
    return `
        <div class="space-y-4 sm:space-y-5" role="status" aria-label="Loading analytics">
            <div class="h-20 rounded-2xl bg-surface-container animate-pulse"></div>
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
                ${Array(4).fill('<div class="h-28 rounded-2xl bg-surface-container animate-pulse"></div>').join('')}
            </div>
            <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
                <div class="lg:col-span-2 h-72 rounded-3xl bg-surface-container animate-pulse"></div>
                <div class="h-72 rounded-3xl bg-surface-container animate-pulse"></div>
            </div>
            <span class="sr-only">Loading analytics data</span>
        </div>
    `;
}

async function loadAnalyticsData(container, sequence, forceRefresh = false) {
    const content = container.querySelector('[data-analytics-content]');
    const refreshButton = container.querySelector('[data-analytics-refresh]');
    const clearButton = container.querySelector('[data-clear-lifetime-history]');
    if (!content) return;

    if (forceRefresh) {
        destroyCharts();
        content.innerHTML = renderLoadingState();
        refreshButton?.classList.add('animate-spin');
        refreshButton?.setAttribute('disabled', '');
    }

    try {
        const usesCloudHistory = state.syncMode === 'CLOUD' && Boolean(state.currentCloudRoomId);
        updateAnalyticsSourceStatus(container);
        const sharedRoom = usesCloudHistory || state.localSharingActive;
        if (clearButton) {
            const hostOnly = sharedRoom && !state.isAdmin;
            clearButton.disabled = false;
            clearButton.classList.toggle('text-error', !hostOnly);
            clearButton.classList.toggle('text-slate-text', hostOnly);
            clearButton.title = hostOnly
                ? 'Only the host can clear shared lifetime history'
                : 'Clear lifetime history';
            clearButton.setAttribute('aria-label', hostOnly
                ? 'Clear lifetime history, host permission required'
                : 'Clear lifetime analytics and activity');
        }
        const lifetimeHistory = await loadLifetimeHistory({ forceCloud: forceRefresh });
        const rawData = lifetimeHistory.analytics;
        // Ignore data returned after navigation or a newer Analytics mount.
        if (!container.isConnected || Number(container.dataset.analyticsView) !== sequence) return;

        const records = normalizeAnalyticsRecords(rawData, CATEGORIES);
        container._activityRecords = lifetimeHistory.activity;
        if (records.length === 0) {
            content.innerHTML = `${renderNoDataState(Array.isArray(rawData) && rawData.length > 0)}${renderLifetimeActivityLog(lifetimeHistory.activity)}`;
            revealRequestedLifetimeActivity(content);
            return;
        }

        container._analyticsRecords = records;
        renderDashboard(container, records, '30d');
    } catch (error) {
        console.error('Unable to render analytics:', error);
        if (container.isConnected) content.innerHTML = renderErrorState();
    } finally {
        refreshButton?.classList.remove('animate-spin');
        refreshButton?.removeAttribute('disabled');
    }
}

function renderNoDataState(hasInvalidData = false) {
    return `
        <section class="ui-panel overflow-hidden">
            <div class="grid lg:grid-cols-[minmax(0,1.05fr)_minmax(320px,.95fr)]">
                <div class="p-6 sm:p-8 lg:p-10 flex flex-col justify-center">
                    <div class="w-12 h-12 rounded-2xl bg-primary-fixed text-primary flex items-center justify-center mb-5" aria-hidden="true">
                        <span class="material-symbols-outlined text-[26px]">${hasInvalidData ? 'data_alert' : 'query_stats'}</span>
                    </div>
                    <p class="eyebrow">Your shopping story</p>
                    <h3 class="font-headline-lg text-[clamp(1.6rem,3vw,2.25rem)] leading-tight text-on-surface mt-2">${hasInvalidData ? 'Purchase dates need attention' : 'Your first insight is one purchase away'}</h3>
                    <p class="font-body-md text-body-md mt-3 max-w-xl text-slate-text">${hasInvalidData
                        ? 'Some saved activity has no usable purchase date. New purchases will be recorded automatically and appear here.'
                        : 'Complete an item in your shopping list and Geo Go will turn that activity into useful trends automatically.'}</p>
                    <div class="flex flex-wrap gap-3 mt-6">
                        <a href="#/cart" class="btn-primary">
                            <span class="material-symbols-outlined text-[19px]" aria-hidden="true">shopping_cart</span>
                            Open shopping list
                        </a>
                        <a href="#/map" class="btn-secondary">
                            <span class="material-symbols-outlined text-[19px]" aria-hidden="true">radar</span>
                            Find a shop
                        </a>
                    </div>
                </div>
                <div class="bg-surface-container-low p-5 sm:p-7 lg:p-8 flex items-center">
                    <ol class="space-y-3 w-full" aria-label="How analytics works">
                        ${emptyStep('1', 'Add what you need', 'Build a focused shopping list before you leave.')}
                        ${emptyStep('2', 'Mark purchases done', 'Geo Go records the item, shopper, category, and time.')}
                        ${emptyStep('3', 'Spot useful patterns', 'Trends become clearer with every completed trip.')}
                    </ol>
                </div>
            </div>
        </section>
    `;
}

function emptyStep(number, title, description) {
    return `
        <li class="p-4 bg-surface-container-lowest rounded-2xl border border-outline-variant/35 flex gap-4 items-start">
            <span class="w-8 h-8 rounded-xl bg-primary text-on-primary flex items-center justify-center font-label-md text-label-md shrink-0">${number}</span>
            <span class="min-w-0">
                <span class="block font-headline-sm text-headline-sm text-on-surface">${title}</span>
                <span class="block font-body-sm text-body-sm text-slate-text mt-0.5">${description}</span>
            </span>
        </li>
    `;
}

function renderErrorState() {
    return `
        <div class="min-h-[300px] py-10 px-6 flex flex-col items-center justify-center text-center bg-error-container rounded-3xl border border-error/20">
            <span class="material-symbols-outlined text-[38px] text-error mb-4" aria-hidden="true">cloud_alert</span>
            <h3 class="font-headline-md text-headline-md text-on-error-container">Analytics could not be loaded</h3>
            <p class="font-body-md text-body-md mt-2 max-w-md text-on-error-container/80">Check your connection and use Refresh to try again. Your shopping list is not affected.</p>
        </div>
    `;
}

function renderDashboard(container, records, selectedRange) {
    const content = container.querySelector('[data-analytics-content]');
    if (!content) return;

    // This function replaces the full dashboard subtree and then rewires its controls.
    destroyCharts();
    container._analyticsSelectedRange = selectedRange;
    container._analyticsDashboardSequence = (container._analyticsDashboardSequence || 0) + 1;
    const dashboardSequence = container._analyticsDashboardSequence;
    const categories = [...new Set(records.map(record => record.category))].sort((a, b) => a.localeCompare(b));
    const buyers = [...new Set(records.map(record => record.buyer))].sort((a, b) => a.localeCompare(b));
    const requestedFilters = container._analyticsFilters || { category: 'all', buyer: 'all', item: '' };
    const filters = {
        category: requestedFilters.category === 'all' || categories.includes(requestedFilters.category) ? requestedFilters.category : 'all',
        buyer: requestedFilters.buyer === 'all' || buyers.includes(requestedFilters.buyer) ? requestedFilters.buyer : 'all',
        item: String(requestedFilters.item || '').trim().slice(0, 80)
    };
    container._analyticsFilters = filters;
    const normalizedItemQuery = filters.item.toLocaleLowerCase();
    const filteredRecords = records.filter(record => (
        (filters.category === 'all' || record.category === filters.category)
        && (filters.buyer === 'all' || record.buyer === filters.buyer)
        && (!normalizedItemQuery || String(record.name || '').toLocaleLowerCase().includes(normalizedItemQuery))
    ));
    const hasFilters = filters.category !== 'all' || filters.buyer !== 'all' || Boolean(filters.item);
    const model = buildAnalyticsModel(filteredRecords, selectedRange);
    const currentItems = Array.isArray(state.groceryItems) ? state.groceryItems : [];
    const completedItems = currentItems.filter(item => item.completed).length;
    const activeItems = Math.max(0, currentItems.length - completedItems);

    content.innerHTML = `
        <div class="space-y-4 sm:space-y-5">
            <section class="ui-panel p-3 sm:p-4" aria-label="Analytics controls">
                <div class="flex flex-col xl:flex-row xl:items-center gap-3">
                    <div class="overflow-x-auto -mx-1 px-1 pb-1 sm:pb-0" role="group" aria-label="Analytics date range">
                        <div class="inline-flex min-w-max items-center gap-1 bg-surface-container-low rounded-xl p-1">
                            ${ANALYTICS_RANGES.map(option => `
                                <button type="button" data-analytics-range="${option.id}" aria-pressed="${option.id === model.range}" class="shrink-0 px-3.5 py-2 rounded-lg font-label-md text-label-md transition-colors focus:outline-none focus:ring-2 focus:ring-primary/30 ${option.id === model.range ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}">${option.label}</button>
                            `).join('')}
                        </div>
                    </div>
                    <div class="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center gap-2 xl:ml-auto xl:justify-end">
                        <label class="relative col-span-2 min-w-0 sm:min-w-[190px]">
                            <span class="sr-only">Filter by item name</span>
                            <span class="material-symbols-outlined text-[18px] text-slate-text absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true">search</span>
                            <input data-analytics-item-filter type="search" value="${escapeHTML(filters.item)}" placeholder="Find an item" autocomplete="off" class="w-full h-10 pl-9 pr-3 rounded-xl border border-outline-variant/45 bg-surface-container-lowest text-on-surface font-label-md text-label-md placeholder:text-slate-text focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary">
                        </label>
                        ${filterSelect('category', 'Category', categories, filters.category)}
                        ${filterSelect('buyer', 'Shopper', buyers, filters.buyer)}
                        ${hasFilters ? `
                            <button type="button" data-clear-analytics-filters class="btn-quiet col-span-2 sm:col-span-1 !justify-center whitespace-nowrap">
                                <span class="material-symbols-outlined text-[18px]" aria-hidden="true">filter_alt_off</span>
                                Clear filters
                            </button>
                        ` : ''}
                    </div>
                </div>
                <div class="flex items-center justify-between gap-3 mt-3 pt-3 border-t border-outline-variant/25">
                    <p class="font-body-sm text-body-sm text-slate-text truncate">${formatDateRange(model.start, model.end)}${hasFilters ? ` · ${formatNumber(filteredRecords.length)} matching` : ''}</p>
                    <button type="button" data-export-analytics ${model.total ? '' : 'disabled'} class="btn-secondary !px-3 !py-2 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed">
                        <span class="material-symbols-outlined text-[18px]">download</span>
                        <span class="hidden sm:inline">Export CSV</span>
                        <span class="sm:hidden">Export</span>
                    </button>
                </div>
            </section>

            ${model.total === 0 ? renderEmptyRange(model, filteredRecords.length, hasFilters) : ''}

            <div class="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
                ${metricCard('shopping_bag', 'Purchases', formatNumber(model.total), formatComparison(model), 'primary')}
                ${metricCard('speed', 'Weekly pace', formatDecimal(model.weeklyAverage), 'items per week', 'secondary')}
                ${metricCard('group', 'Active shoppers', formatNumber(model.activeBuyers), pluralise(model.activeBuyers, 'contributor'), 'tertiary')}
                ${metricCard('calendar_month', 'Shopping days', formatNumber(model.activeDays), `${formatDecimal(model.consistency)}% of days`, 'primary')}
                ${metricCard('category', 'Top category', model.topCategory?.label || '—', model.topCategory ? pluralise(model.topCategory.count, 'purchase') : 'No activity', 'warning')}
                ${metricCard('local_fire_department', 'Longest streak', formatNumber(model.longestStreak), pluralise(model.longestStreak, 'consecutive day'), 'error')}
            </div>

            <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
                ${chartCard({
                    title: 'Purchase activity',
                    subtitle: `Purchases per ${model.trend.unit} · ${model.rangeLabel.toLowerCase()}`,
                    icon: 'show_chart',
                    canvasId: 'activityTrendChart',
                    classes: 'lg:col-span-2',
                    height: 'h-[260px] sm:h-[310px]'
                })}
                ${renderSnapshot(model, activeItems, completedItems)}
            </div>

            <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
                ${chartCard({
                    title: 'Category mix',
                    subtitle: 'Where purchases are concentrated',
                    icon: 'donut_large',
                    canvasId: 'categoryMixChart',
                    height: 'h-[290px]'
                })}
                ${chartCard({
                    title: 'Team contribution',
                    subtitle: 'Items purchased by each shopper',
                    icon: 'groups',
                    canvasId: 'buyerChart',
                    height: 'h-[290px]'
                })}
                ${chartCard({
                    title: 'Weekly shopping rhythm',
                    subtitle: 'Purchases by day of the week',
                    icon: 'date_range',
                    canvasId: 'weekdayChart',
                    classes: 'lg:col-span-2',
                    height: 'h-[250px]'
                })}
            </div>

            <div class="grid grid-cols-1 xl:grid-cols-5 gap-4 sm:gap-5">
                <section class="xl:col-span-3 ui-panel overflow-hidden">
                    <div class="p-5 border-b border-outline-variant/20">
                        <div class="flex items-center gap-3">
                            <span class="w-10 h-10 rounded-xl bg-primary-fixed text-primary flex items-center justify-center material-symbols-outlined">leaderboard</span>
                            <div>
                                <h3 class="font-headline-sm text-headline-sm text-on-surface">Most purchased items</h3>
                                <p class="font-body-sm text-body-sm text-slate-text">Frequency, category, share, and latest purchase</p>
                            </div>
                        </div>
                    </div>
                    ${renderPopularItems(model)}
                </section>

                <section class="xl:col-span-2 ui-panel overflow-hidden" data-recent-purchases>
                    <div class="p-5 border-b border-outline-variant/20">
                        <div class="flex items-center gap-3">
                            <span class="w-10 h-10 rounded-xl bg-secondary-container text-on-secondary-fixed-variant flex items-center justify-center material-symbols-outlined">history</span>
                            <div>
                                <h3 class="font-headline-sm text-headline-sm text-on-surface">Recent purchases</h3>
                                <p class="font-body-sm text-body-sm text-slate-text">Latest purchases from everyone in this room</p>
                            </div>
                        </div>
                    </div>
                    ${renderRecentActivity(model)}
                </section>
            </div>

            ${renderLifetimePurchaseHistory(records)}

            ${renderLifetimeActivityLog(container._activityRecords || [])}

            <footer class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-1 text-slate-text font-body-sm text-body-sm">
                <p>Showing ${formatNumber(model.total)} in this period${hasFilters ? ` from ${formatNumber(records.length)} recorded purchases` : ` of ${formatNumber(records.length)} recorded purchases`}.</p>
                <p>Updated ${new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</p>
            </footer>
        </div>
    `;

    content.querySelectorAll('[data-analytics-range]').forEach(button => {
        button.addEventListener('click', () => renderDashboard(container, records, button.dataset.analyticsRange));
    });
    content.querySelectorAll('[data-analytics-filter]').forEach(select => {
        select.addEventListener('change', () => {
            container._analyticsFilters = {
                ...filters,
                [select.dataset.analyticsFilter]: select.value
            };
            renderDashboard(container, records, selectedRange);
        });
    });
    content.querySelector('[data-analytics-item-filter]')?.addEventListener('input', event => {
        const input = event.currentTarget;
        clearTimeout(container._analyticsItemFilterTimer);
        container._analyticsItemFilterTimer = setTimeout(() => {
            container._analyticsFilters = { ...filters, item: input.value };
            renderDashboard(container, records, selectedRange);
            requestAnimationFrame(() => {
                // Full rerender replaces the input, so restore typing focus explicitly.
                const nextInput = container.querySelector('[data-analytics-item-filter]');
                nextInput?.focus();
                nextInput?.setSelectionRange?.(nextInput.value.length, nextInput.value.length);
            });
        }, 280);
    });
    content.querySelector('[data-clear-analytics-filters]')?.addEventListener('click', () => {
        clearTimeout(container._analyticsItemFilterTimer);
        container._analyticsFilters = { category: 'all', buyer: 'all', item: '' };
        renderDashboard(container, records, selectedRange);
    });
    content.querySelector('[data-view-all-analytics]')?.addEventListener('click', () => renderDashboard(container, records, 'all'));
    content.querySelector('[data-export-analytics]')?.addEventListener('click', () => exportAnalytics(model.records));

    requestAnimationFrame(() => {
        // Canvases must be connected, and only the newest filter render may own charts.
        if (container._analyticsDashboardSequence === dashboardSequence) {
            renderCharts(
                content,
                model,
                () => container.isConnected && container._analyticsDashboardSequence === dashboardSequence
            );
        }
    });
    revealRequestedLifetimeActivity(content);
}

function revealRequestedLifetimeActivity(content) {
    // Dashboard stores this one-shot handoff before Analytics is mounted.
    if (sessionStorage.getItem('geoGo_openLifetimeActivity') !== 'true') return;
    sessionStorage.removeItem('geoGo_openLifetimeActivity');
    requestAnimationFrame(() => {
        const panel = content?.querySelector('[data-lifetime-activity]');
        panel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        panel?.setAttribute('tabindex', '-1');
        panel?.focus({ preventScroll: true });
    });
}

function activityIcon(type) {
    if (type === 'completed') return 'check_circle';
    if (type === 'not_found') return 'search_off';
    if (type === 'restored') return 'undo';
    if (type === 'deleted') return 'delete';
    if (type === 'added') return 'add';
    if (type === 'shopping_started' || type === 'shopping_ended') return 'radar';
    if (type === 'member_invited') return 'person_add';
    return 'history';
}

function activityMember(record) {
    const actorEmail = String(record?.actorEmail || '').trim().toLowerCase();
    const actorId = String(record?.actorId || '');
    return (state.familyMembers || []).find(member => (
        (actorEmail && String(member.email || member.contact || '').trim().toLowerCase() === actorEmail)
        || (actorId && String(member.id || '') === actorId)
    ));
}

function activityInitials(name) {
    return String(name || 'Room member').trim().split(/\s+/).slice(0, 2)
        .map(part => part[0]?.toUpperCase() || '').join('') || 'RM';
}

function safeActivityPhoto(record) {
    const candidateValue = record?.actorPhoto || activityMember(record)?.photo || '';
    try {
        const candidate = new URL(String(candidateValue), document.baseURI);
        if (candidate.protocol === 'https:' || (candidate.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(candidate.hostname))) {
            return candidate.href;
        }
    } catch {}
    return '';
}

function displayDeviceLabel(record) {
    const label = String(record?.deviceLabel || '').trim();
    return label || 'Unknown device';
}

function renderActivityAvatar(record) {
    const name = record?.actorName || activityMember(record)?.name || 'Room member';
    const photo = safeActivityPhoto(record);
    return `
        <span data-activity-avatar class="relative w-11 h-11 shrink-0" aria-label="${escapeHTML(name)} profile picture">
            <span class="absolute inset-0 rounded-xl bg-primary-fixed text-primary flex items-center justify-center overflow-hidden border border-outline-variant/40">
                <span class="text-[12px] font-extrabold">${escapeHTML(activityInitials(name))}</span>
                ${photo ? `<img src="${escapeHTML(photo)}" alt="${escapeHTML(name)} profile photo" referrerpolicy="no-referrer" loading="lazy" decoding="async" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()">` : ''}
            </span>
            <span class="absolute -right-1 -bottom-1 z-10 w-5 h-5 rounded-full bg-white text-primary border border-outline-variant/50 flex items-center justify-center material-symbols-outlined text-[11px]" aria-hidden="true">${activityIcon(record?.type)}</span>
        </span>
    `;
}

function renderLifetimeActivityLog(activityRecords = []) {
    const records = [...activityRecords]
        .sort((a, b) => Number(b.at || 0) - Number(a.at || 0));
    const endedSessionIds = new Set(records
        .filter(record => record.type === 'shopping_ended' && record.sessionId)
        .map(record => String(record.sessionId)));
    const latestEndByActor = new Map();
    records.filter(record => record.type === 'shopping_ended').forEach(record => {
        const key = String(record.deviceId || record.actorEmail || record.actorId || record.actorName || 'room-member');
        latestEndByActor.set(key, Math.max(latestEndByActor.get(key) || 0, Number(record.at) || 0));
    });
    const activityDescription = record => {
        if (record.type !== 'shopping_started') return describeActivity(record);
        const actorKey = String(record.deviceId || record.actorEmail || record.actorId || record.actorName || 'room-member');
        const finished = (record.sessionId && endedSessionIds.has(String(record.sessionId)))
            || Number(latestEndByActor.get(actorKey) || 0) > Number(record.at || 0);
        return finished ? 'started a shopping trip (trip ended)' : describeActivity(record);
    };
    return `
        <section class="ui-panel overflow-hidden mt-4 sm:mt-5" data-lifetime-activity>
            <div class="p-5 border-b border-outline-variant/20 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div class="flex items-center gap-3">
                    <span class="w-10 h-10 rounded-xl bg-primary-fixed text-primary flex items-center justify-center material-symbols-outlined">history</span>
                    <div>
                        <h3 class="font-headline-sm text-headline-sm text-on-surface">Lifetime room activity</h3>
                        <p class="font-body-sm text-body-sm text-slate-text">Who did what and the exact time · saved until the host clears it</p>
                    </div>
                </div>
                <span class="status-pill self-start">${formatNumber(activityRecords.length)} events</span>
            </div>
            ${records.length ? `
                <ol class="divide-y divide-outline-variant/25 max-h-[32rem] overflow-y-auto custom-scrollbar">
                    ${records.map(record => `
                        <li class="px-4 sm:px-5 py-3 flex items-center gap-3 min-w-0" style="content-visibility:auto;contain-intrinsic-size:68px">
                            ${renderActivityAvatar(record)}
                            <span class="min-w-0 flex-1">
                                <span class="block text-[13px] text-on-surface"><strong>${escapeHTML(record.actorName || 'Room member')}</strong> ${escapeHTML(activityDescription(record))}</span>
                                <time class="block text-[11px] font-semibold text-slate-text mt-0.5" datetime="${new Date(Number(record.at) || Date.now()).toISOString()}">${escapeHTML(new Date(Number(record.at) || Date.now()).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))} · <span data-device-label>${escapeHTML(displayDeviceLabel(record))}</span></time>
                            </span>
                        </li>
                    `).join('')}
                </ol>
            ` : '<p class="px-5 py-8 text-center text-[13px] text-slate-text">No room actions recorded yet.</p>'}
        </section>
    `;
}

function filterSelect(name, label, options, selectedValue) {
    const pluralLabel = label === 'Category' ? 'categories' : 'shoppers';
    return `
        <label class="relative min-w-0 sm:min-w-[150px]">
            <span class="sr-only">Filter by ${label.toLowerCase()}</span>
            <span class="material-symbols-outlined text-[18px] text-slate-text absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true">${name === 'category' ? 'category' : 'person'}</span>
            <select data-analytics-filter="${name}" class="w-full h-10 pl-9 pr-8 rounded-xl border border-outline-variant/45 bg-surface-container-lowest text-on-surface font-label-md text-label-md appearance-none focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary">
                <option value="all">All ${pluralLabel}</option>
                ${options.map(option => `<option value="${escapeHTML(option)}" ${option === selectedValue ? 'selected' : ''}>${escapeHTML(option)}</option>`).join('')}
            </select>
            <span class="material-symbols-outlined text-[17px] text-slate-text absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true">expand_more</span>
        </label>
    `;
}

function metricCard(icon, label, value, detail, tone) {
    const tones = {
        primary: 'bg-primary-fixed text-primary',
        secondary: 'bg-secondary-container text-on-secondary-fixed-variant',
        tertiary: 'bg-tertiary-fixed text-on-tertiary-fixed-variant',
        warning: 'bg-[#fff3d6] text-[#805500]',
        error: 'bg-error-container text-error'
    };
    const safeValue = escapeHTML(value);
    return `
        <article class="ui-panel min-w-0 p-4 sm:p-5">
            <div class="flex items-start justify-between gap-3">
                <p class="font-label-md text-label-md text-slate-text leading-tight pt-1">${label}</p>
                <span class="w-9 h-9 rounded-xl ${tones[tone] || tones.primary} flex items-center justify-center shrink-0" aria-hidden="true">
                    <span class="material-symbols-outlined text-[20px]">${icon}</span>
                </span>
            </div>
            <p class="font-headline-lg text-[clamp(1.35rem,3vw,1.8rem)] text-on-surface font-bold mt-2 leading-tight break-words">${safeValue}</p>
            <p class="font-body-sm text-body-sm text-slate-text mt-1.5 leading-snug break-words">${escapeHTML(detail)}</p>
        </article>
    `;
}

function chartCard({ title, subtitle, icon, canvasId, classes = '', height }) {
    return `
        <section class="${classes} ui-panel p-4 sm:p-5 min-w-0">
            <div class="flex items-start gap-3 mb-4">
                <span class="w-9 h-9 rounded-xl bg-primary-fixed text-primary flex items-center justify-center material-symbols-outlined shrink-0" aria-hidden="true">${icon}</span>
                <div class="min-w-0">
                    <h3 class="font-headline-sm text-headline-sm text-on-surface">${title}</h3>
                    <p class="font-body-sm text-body-sm text-slate-text">${subtitle}</p>
                </div>
            </div>
            <div class="w-full ${height} relative">
                <canvas id="${canvasId}" role="img" aria-label="${title}"></canvas>
                <div data-chart-fallback class="hidden absolute inset-0 rounded-2xl bg-surface-container-low flex-col items-center justify-center text-center p-6">
                    <span class="material-symbols-outlined text-[32px] text-outline mb-2">insert_chart</span>
                    <p class="font-body-sm text-body-sm text-slate-text">The chart could not be displayed. Detailed values remain available below.</p>
                </div>
            </div>
        </section>
    `;
}

function renderSnapshot(model, activeItems, completedItems) {
    return `
        <section class="brand-panel text-on-primary p-5 sm:p-6 relative overflow-hidden">
            <div class="absolute -top-16 -right-12 w-44 h-44 bg-white/10 rounded-full blur-2xl" aria-hidden="true"></div>
            <div class="relative">
                <div class="flex items-start justify-between gap-3">
                    <div>
                        <p class="font-label-md text-label-md text-white/70">Period snapshot</p>
                        <h3 class="font-headline-md text-headline-md mt-1">Useful signals</h3>
                    </div>
                    <span class="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center material-symbols-outlined text-[23px] text-white/90" aria-hidden="true">tips_and_updates</span>
                </div>
                <div class="space-y-3 mt-5">
                    ${snapshotRow('trophy', 'Most purchased', model.topItem ? `${model.topItem.label} · ${model.topItem.count}` : 'No purchases yet')}
                    ${snapshotRow('schedule', 'Preferred time', model.busiestPeriod ? `${model.busiestPeriod.label} · ${model.busiestPeriod.count}` : 'Not enough data')}
                    ${snapshotRow('event_available', 'Busiest weekday', model.busiestDay ? `${model.busiestDay.label} · ${model.busiestDay.count}` : 'Not enough data')}
                    ${snapshotRow('person', 'Top contributor', model.topBuyer ? `${model.topBuyer.label} · ${model.topBuyer.count}` : 'No purchases yet')}
                </div>
                <div class="mt-5 pt-4 border-t border-white/20">
                    <div class="rounded-2xl bg-white/10 p-4 flex items-center gap-4">
                        <div class="w-14 h-14 rounded-2xl bg-white text-primary flex items-center justify-center font-headline-lg text-[1.65rem] font-bold shrink-0">${formatNumber(activeItems)}</div>
                        <div class="min-w-0 flex-1">
                            <p class="font-headline-sm text-headline-sm">${activeItems === 1 ? 'Item' : 'Items'} still needed</p>
                            <p class="font-body-sm text-body-sm text-white/75 mt-0.5">${formatNumber(completedItems)} completed ${completedItems === 1 ? 'item' : 'items'} saved in history</p>
                        </div>
                        <a href="#/cart" class="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center shrink-0" aria-label="Open shopping list">
                            <span class="material-symbols-outlined text-[20px]" aria-hidden="true">arrow_forward</span>
                        </a>
                    </div>
                </div>
            </div>
        </section>
    `;
}

function snapshotRow(icon, label, value) {
    return `
        <div class="flex items-center gap-3 min-w-0">
            <span class="material-symbols-outlined text-[19px] text-secondary-fixed shrink-0">${icon}</span>
            <p class="font-body-sm text-body-sm text-white/75 min-w-0"><span>${label}:</span> <strong class="text-white font-semibold">${escapeHTML(value)}</strong></p>
        </div>
    `;
}

function renderEmptyRange(model, allRecordCount, hasFilters = false) {
    const noFilterMatches = hasFilters && allRecordCount === 0;
    return `
        <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 rounded-2xl bg-tertiary-fixed text-on-tertiary-fixed border border-tertiary-fixed-dim/70">
            <div class="flex items-start gap-3">
                <span class="w-9 h-9 rounded-xl bg-white/50 flex items-center justify-center material-symbols-outlined shrink-0" aria-hidden="true">${noFilterMatches ? 'filter_alt_off' : 'event_busy'}</span>
                <div>
                    <p class="font-headline-sm text-headline-sm">${noFilterMatches ? 'No purchases match these filters' : 'No purchases in this period'}</p>
                    <p class="font-body-sm text-body-sm opacity-80">${noFilterMatches
                        ? 'Try another item, category, or shopper, or clear the filters to see the full history.'
                        : `There ${allRecordCount === 1 ? 'is' : 'are'} ${pluralise(allRecordCount, 'purchase')} in the filtered history.`}</p>
                </div>
            </div>
            ${noFilterMatches ? '' : '<button type="button" data-view-all-analytics class="self-start sm:self-auto shrink-0 px-4 py-2 rounded-xl bg-on-tertiary-fixed text-white font-label-md text-label-md hover:opacity-90">View all time</button>'}
        </div>
    `;
}

function renderPopularItems(model) {
    if (!model.items.length) {
        return renderCompactEmpty('inventory_2', 'No item rankings in this period.');
    }

    return `
        <div class="overflow-x-auto">
            <table class="w-full min-w-[620px] text-left">
                <thead class="bg-surface-container-low font-label-md text-label-md text-slate-text uppercase">
                    <tr>
                        <th class="px-5 sm:px-6 py-3 font-medium">Item</th>
                        <th class="px-4 py-3 font-medium">Category</th>
                        <th class="px-4 py-3 font-medium">Purchases</th>
                        <th class="px-4 py-3 font-medium">Share</th>
                        <th class="px-5 sm:px-6 py-3 font-medium">Last purchased</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-outline-variant/20">
                    ${model.items.map((item, index) => `
                        <tr class="hover:bg-surface-container-low/70 transition-colors">
                            <td class="px-5 sm:px-6 py-4">
                                <div class="flex items-center gap-3">
                                    <span class="w-7 h-7 rounded-lg ${index < 3 ? 'bg-primary text-on-primary' : 'bg-surface-container text-slate-text'} flex items-center justify-center font-label-md text-label-md shrink-0">${index + 1}</span>
                                    <span class="font-body-md text-body-md font-semibold text-on-surface">${escapeHTML(item.label)}</span>
                                </div>
                            </td>
                            <td class="px-4 py-4 font-body-sm text-body-sm text-slate-text">${escapeHTML(item.category)}</td>
                            <td class="px-4 py-4 font-headline-sm text-headline-sm text-on-surface">${formatNumber(item.count)}</td>
                            <td class="px-4 py-4">
                                <div class="flex items-center gap-2">
                                    <div class="w-16 h-1.5 rounded-full bg-surface-container overflow-hidden"><div class="h-full bg-primary rounded-full" style="width:${Math.min(100, item.share)}%"></div></div>
                                    <span class="font-body-sm text-body-sm text-slate-text">${formatDecimal(item.share)}%</span>
                                </div>
                            </td>
                            <td class="px-5 sm:px-6 py-4 font-body-sm text-body-sm text-slate-text whitespace-nowrap">${formatShortDate(item.lastPurchasedAt)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    `;
}

function renderRecentActivity(model) {
    if (!model.recent.length) {
        return renderCompactEmpty('history_toggle_off', 'No recent activity in this period.');
    }

    return `
        <ol class="divide-y divide-outline-variant/20">
            ${model.recent.map(record => `
                <li class="p-4 sm:px-6 flex items-start gap-3 hover:bg-surface-container-low/60 transition-colors">
                    ${renderActivityAvatar({
                        actorName: record.buyer,
                        actorEmail: record.buyerEmail,
                        actorPhoto: record.buyerPhoto,
                        type: 'completed'
                    })}
                    <div class="min-w-0 flex-1">
                        <div class="flex items-start justify-between gap-3">
                            <p class="font-body-md text-body-md font-semibold text-on-surface truncate" title="${escapeHTML(record.name)}">${escapeHTML(record.name)}</p>
                            <time class="font-label-md text-label-md text-slate-text whitespace-nowrap" datetime="${record.purchasedAt.toISOString()}">${formatRelativeDate(record.purchasedAt)}</time>
                        </div>
                        <p class="font-body-sm text-body-sm text-slate-text mt-0.5 truncate">Bought by ${escapeHTML(record.buyer)} · ${escapeHTML(record.category)}</p>
                        <p data-device-label class="font-label-md text-label-md text-slate-text mt-1 flex items-center gap-1"><span class="material-symbols-outlined text-[14px]" aria-hidden="true">devices</span>${escapeHTML(displayDeviceLabel(record))}</p>
                    </div>
                </li>
            `).join('')}
        </ol>
    `;
}

function renderLifetimePurchaseHistory(records = []) {
    const purchases = [...records].sort((a, b) => b.timestamp - a.timestamp);
    return `
        <section class="ui-panel overflow-hidden" data-lifetime-purchases>
            <div class="p-5 border-b border-outline-variant/20 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div class="flex items-center gap-3">
                    <span class="w-10 h-10 rounded-xl bg-secondary-container text-on-secondary-fixed-variant flex items-center justify-center material-symbols-outlined" aria-hidden="true">receipt_long</span>
                    <div>
                        <h3 class="font-headline-sm text-headline-sm text-on-surface">Lifetime purchase history</h3>
                        <p class="font-body-sm text-body-sm text-slate-text">Every purchased item shared with all room members</p>
                    </div>
                </div>
                <span class="status-pill self-start">${formatNumber(purchases.length)} purchases</span>
            </div>
            ${purchases.length ? `
                <ol class="divide-y divide-outline-variant/25 max-h-[36rem] overflow-y-auto custom-scrollbar">
                    ${purchases.map(record => `
                        <li class="px-4 sm:px-5 py-3 flex items-center gap-3 min-w-0" style="content-visibility:auto;contain-intrinsic-size:72px">
                            ${renderActivityAvatar({
                                actorName: record.buyer,
                                actorEmail: record.buyerEmail,
                                actorPhoto: record.buyerPhoto,
                                type: 'completed'
                            })}
                            <span class="min-w-0 flex-1">
                                <span class="block text-[14px] font-extrabold text-on-surface truncate" title="${escapeHTML(record.name)}">${escapeHTML(record.name)}</span>
                                <span class="block text-[12px] text-slate-text mt-0.5 truncate">Bought by ${escapeHTML(record.buyer)} · ${escapeHTML(record.category)}</span>
                                <time class="block text-[11px] font-semibold text-slate-text mt-0.5" datetime="${record.purchasedAt.toISOString()}">${escapeHTML(record.purchasedAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))} · <span data-device-label>${escapeHTML(displayDeviceLabel(record))}</span></time>
                            </span>
                        </li>
                    `).join('')}
                </ol>
            ` : '<p class="px-5 py-8 text-center text-[13px] text-slate-text">No purchases have been recorded in this room yet.</p>'}
        </section>
    `;
}

function renderCompactEmpty(icon, message) {
    return `
        <div class="min-h-[220px] flex flex-col items-center justify-center text-center p-8 text-slate-text">
            <span class="material-symbols-outlined text-[36px] text-outline mb-3">${icon}</span>
            <p class="font-body-md text-body-md">${message}</p>
        </div>
    `;
}

async function renderCharts(content, model, isCurrent) {
    // Dynamic imports may settle after filters or routes changed; guard both boundaries.
    if (!content.isConnected || !isCurrent()) return;

    let ChartConstructor;
    try {
        ChartConstructor = await loadChartConstructor();
    } catch (error) {
        console.error('Chart library could not be loaded:', error);
    }

    if (!ChartConstructor || !content.isConnected || !isCurrent()) {
        if (!content.isConnected || !isCurrent()) return;
        content.querySelectorAll('[data-chart-fallback]').forEach(fallback => {
            fallback.classList.remove('hidden');
            fallback.classList.add('flex');
        });
        return;
    }

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const animation = reducedMotion ? false : { duration: 450 };
    const baseOptions = {
        responsive: true,
        maintainAspectRatio: false,
        animation,
        interaction: { intersect: false, mode: 'index' },
        plugins: {
            legend: { labels: { color: '#425466', usePointStyle: true, pointStyle: 'circle', padding: 16 } },
            tooltip: {
                backgroundColor: '#2d3133',
                titleColor: '#ffffff',
                bodyColor: '#eef1f4',
                padding: 12,
                cornerRadius: 10,
                displayColors: true
            }
        }
    };

    createChart(ChartConstructor, content, 'activityTrendChart', context => {
        const gradient = context.createLinearGradient(0, 0, 0, 330);
        gradient.addColorStop(0, 'rgba(81, 70, 229, .24)');
        gradient.addColorStop(1, 'rgba(81, 70, 229, 0)');
        return {
            type: 'line',
            data: {
                labels: model.trend.labels,
                datasets: [{
                    label: 'Purchases',
                    data: model.trend.values,
                    borderColor: '#5146e5',
                    backgroundColor: gradient,
                    borderWidth: 3,
                    pointRadius: model.trend.values.length > 35 ? 0 : 2.5,
                    pointHoverRadius: 5,
                    pointBackgroundColor: '#ffffff',
                    pointBorderColor: '#5146e5',
                    pointBorderWidth: 2,
                    fill: true,
                    tension: 0.35
                }]
            },
            options: {
                ...baseOptions,
                scales: chartScales({ maxTicks: 8 }),
                plugins: { ...baseOptions.plugins, legend: { display: false } }
            }
        };
    });

    const categoryData = collapseChartRows(model.categories, 7);
    createChart(ChartConstructor, content, 'categoryMixChart', () => ({
        type: 'doughnut',
        data: {
            labels: categoryData.labels,
            datasets: [{
                data: categoryData.values,
                backgroundColor: CHART_COLORS.slice(0, categoryData.values.length),
                borderColor: '#ffffff',
                borderWidth: 3,
                hoverOffset: 5
            }]
        },
        options: {
            ...baseOptions,
            cutout: '68%',
            plugins: {
                ...baseOptions.plugins,
                legend: { position: 'bottom', labels: { ...baseOptions.plugins.legend.labels, boxWidth: 9 } },
                tooltip: {
                    ...baseOptions.plugins.tooltip,
                    callbacks: {
                        label: tooltip => {
                            const percentage = model.total ? (tooltip.raw / model.total) * 100 : 0;
                            return ` ${tooltip.label}: ${tooltip.raw} (${formatDecimal(percentage)}%)`;
                        }
                    }
                }
            }
        }
    }));

    createChart(ChartConstructor, content, 'buyerChart', () => ({
        type: 'bar',
        data: {
            labels: model.buyers.slice(0, 8).map(row => row.label),
            datasets: [{
                label: 'Purchases',
                data: model.buyers.slice(0, 8).map(row => row.count),
                backgroundColor: '#087a5b',
                hoverBackgroundColor: '#056448',
                borderRadius: 7,
                borderSkipped: false,
                barThickness: 18
            }]
        },
        options: {
            ...baseOptions,
            indexAxis: 'y',
            plugins: { ...baseOptions.plugins, legend: { display: false } },
            scales: horizontalScales()
        }
    }));

    createChart(ChartConstructor, content, 'weekdayChart', () => ({
        type: 'bar',
        data: {
            labels: model.weekdays.labels,
            datasets: [{
                label: 'Purchases',
                data: model.weekdays.values,
                backgroundColor: model.weekdays.values.map((_, index) => index >= 5 ? '#f59e0b' : '#5146e5'),
                hoverBackgroundColor: model.weekdays.values.map((_, index) => index >= 5 ? '#d97706' : '#4036c8'),
                borderRadius: 8,
                borderSkipped: false,
                maxBarThickness: 42
            }]
        },
        options: {
            ...baseOptions,
            plugins: { ...baseOptions.plugins, legend: { display: false } },
            scales: chartScales({ maxTicks: 7 })
        }
    }));
}

function createChart(ChartConstructor, content, id, configFactory) {
    const canvas = content.querySelector(`#${id}`);
    if (!canvas) return;
    try {
        const context = canvas.getContext('2d');
        const chart = new ChartConstructor(context, configFactory(context));
        chartInstances.add(chart);
    } catch (error) {
        console.error(`Failed to render ${id}:`, error);
        const fallback = canvas.parentElement?.querySelector('[data-chart-fallback]');
        fallback?.classList.remove('hidden');
        fallback?.classList.add('flex');
    }
}

function chartScales({ maxTicks }) {
    return {
        y: {
            beginAtZero: true,
            ticks: { color: '#777587', precision: 0, maxTicksLimit: 6 },
            border: { display: false },
            grid: { color: 'rgba(199, 196, 216, .45)' }
        },
        x: {
            ticks: { color: '#777587', maxTicksLimit: maxTicks, maxRotation: 0, autoSkip: true },
            border: { display: false },
            grid: { display: false }
        }
    };
}

function horizontalScales() {
    return {
        x: {
            beginAtZero: true,
            ticks: { color: '#777587', precision: 0, maxTicksLimit: 6 },
            border: { display: false },
            grid: { color: 'rgba(199, 196, 216, .45)' }
        },
        y: {
            ticks: { color: '#425466' },
            border: { display: false },
            grid: { display: false }
        }
    };
}

function collapseChartRows(rows, limit) {
    if (rows.length <= limit) {
        return { labels: rows.map(row => row.label), values: rows.map(row => row.count) };
    }
    const visible = rows.slice(0, limit - 1);
    const otherCount = rows.slice(limit - 1).reduce((sum, row) => sum + row.count, 0);
    return {
        labels: [...visible.map(row => row.label), 'Other'],
        values: [...visible.map(row => row.count), otherCount]
    };
}

function exportAnalytics(records) {
    if (!records.length) return;
    const csv = `\uFEFF${buildAnalyticsCsv(records)}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `geo-go-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    // Keep the object URL alive through the browser's download dispatch.
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

function formatComparison(model) {
    if (model.previousTotal == null) return `${model.durationDays} days in view`;
    if (model.previousTotal === 0) return model.total ? 'New activity this period' : 'No change from prior period';
    if (model.changePercent === 0) return 'Same as prior period';
    return `${model.changePercent > 0 ? '+' : ''}${Math.round(model.changePercent)}% vs prior period`;
}

function formatDateRange(start, end) {
    const sameYear = start.getFullYear() === end.getFullYear();
    const startText = start.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' });
    const endText = end.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    return `${startText} – ${endText}`;
}

function formatShortDate(date) {
    if (!date) return '—';
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

function formatRelativeDate(date) {
    const today = new Date();
    const currentKey = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    const dateKey = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const difference = Math.round((currentKey - dateKey) / (24 * 60 * 60 * 1000));
    const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (difference === 0) return `Today · ${time}`;
    if (difference === 1) return 'Yesterday';
    return formatShortDate(date);
}

function formatNumber(value) {
    return new Intl.NumberFormat().format(Number(value) || 0);
}

function formatDecimal(value) {
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(Number(value) || 0);
}

function pluralise(count, singular) {
    return `${formatNumber(count)} ${singular}${count === 1 ? '' : 's'}`;
}
