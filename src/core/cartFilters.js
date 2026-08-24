export const CART_VIEW_INTENT_KEY = 'geoGo_cartViewIntent';

const CART_VIEW_FILTERS = Object.freeze({
    high: Object.freeze({ status: 'all', priority: 'High' }),
    medium: Object.freeze({ status: 'all', priority: 'Medium' }),
    not_found: Object.freeze({ status: 'not_found', priority: 'all' }),
    all: Object.freeze({ status: 'all', priority: 'all' })
});

function getSessionStorage() {
    try {
        return globalThis.sessionStorage || null;
    } catch {
        return null;
    }
}

function normalizeCartView(view) {
    const normalized = String(view || '').trim().toLowerCase();
    return Object.hasOwn(CART_VIEW_FILTERS, normalized) ? normalized : null;
}

export function getCartFiltersForView(view) {
    const normalizedView = normalizeCartView(view);
    if (!normalizedView) return null;
    return { ...CART_VIEW_FILTERS[normalizedView] };
}

/**
 * Save a dashboard-to-cart view request for the current tab. The cart consumes
 * and removes it on its next mount, so ordinary cart visits keep their defaults.
 */
export function saveCartViewIntent(view, storage = getSessionStorage()) {
    const normalizedView = normalizeCartView(view);
    if (!normalizedView || !storage) return false;

    try {
        storage.setItem(CART_VIEW_INTENT_KEY, normalizedView);
        return true;
    } catch {
        return false;
    }
}

export function consumeCartViewIntent(storage = getSessionStorage()) {
    if (!storage) return null;

    let storedView = null;
    try {
        storedView = storage.getItem(CART_VIEW_INTENT_KEY);
        storage.removeItem(CART_VIEW_INTENT_KEY);
    } catch {
        return null;
    }

    const view = normalizeCartView(storedView);
    if (!view) return null;
    return { view, ...CART_VIEW_FILTERS[view] };
}

// Legacy items without an explicit priority have always behaved as Medium.
export function normalizeCartPriority(priority) {
    const normalized = String(priority || '').trim().toLowerCase();
    if (normalized === 'high') return 'High';
    if (normalized === 'low') return 'Low';
    return 'Medium';
}

export function matchesCartFilters(
    item,
    { status = 'all', priority = 'all' } = {},
    notFound = item?.availability === 'not_found'
) {
    const matchesStatus = status === 'all'
        || (status === 'not_found' && notFound)
        || (status === 'needed' && !notFound);
    const matchesPriority = priority === 'all'
        || normalizeCartPriority(item?.priority) === priority;
    return matchesStatus && matchesPriority;
}
