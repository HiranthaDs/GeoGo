const SUPERMARKET_CATEGORIES = new Set([
    'supermarket', 'convenience', 'bakery', 'butcher', 'seafood', 'greengrocer',
    'pastry', 'chocolate', 'cheese', 'spices', 'deli', 'dairy', 'beverages', 'alcohol'
]);

export function canBuyItemAtStore(itemCategory, storeCategory) {
    if (!itemCategory || !storeCategory) return false;
    if (itemCategory === storeCategory) return true;
    if (itemCategory === 'supermarket' && storeCategory === 'convenience') return true;
    // A supermarket is treated as an umbrella for food categories, while
    // specialist shops still require an exact category match.
    return storeCategory === 'supermarket' && SUPERMARKET_CATEGORIES.has(itemCategory);
}

export function isItemBuyableAtStore(item, store) {
    if (!item || !store) return false;
    const itemId = String(item.id ?? '');
    const listedAtStore = Array.isArray(store.buyableItems)
        && store.buyableItems.some(candidate => String(candidate?.id ?? '') === itemId);
    if (listedAtStore) return true;
    return canBuyItemAtStore(item.categoryId || 'supermarket', store.storeCategory);
}

export function sortItemsForPreferredStore(items, store) {
    const source = Array.isArray(items) ? items : [];
    if (!store) return [...source];

    return source
        .map((item, index) => ({ item, index, preferred: isItemBuyableAtStore(item, store) }))
        .sort((a, b) => Number(b.preferred) - Number(a.preferred) || a.index - b.index)
        .map(entry => entry.item);
}
