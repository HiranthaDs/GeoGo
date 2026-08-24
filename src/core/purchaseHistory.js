function purchaseTime(value) {
    if (value && typeof value.toMillis === 'function') return Number(value.toMillis()) || 0;
    if (value && typeof value.toDate === 'function') return Number(value.toDate()?.getTime?.()) || 0;
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(String(value || ''));
    return Number.isFinite(parsed) ? parsed : 0;
}

export function purchaseRecordsFromCompletedItems(items = [], { after = 0 } = {}) {
    const clearedAt = Math.max(0, Number(after) || 0);
    const records = new Map();
    // Completed cart items are a recovery source when a history subcollection
    // is empty; purchaseId keeps that recovery idempotent.
    (Array.isArray(items) ? items : []).forEach(item => {
        if (!item?.completed) return;
        const boughtAt = purchaseTime(item.boughtAt);
        if (!boughtAt || boughtAt <= clearedAt) return;
        const purchaseId = String(item.purchaseId || item.id || '');
        if (!purchaseId) return;
        records.set(purchaseId, {
            id: `purchase-${purchaseId}`,
            purchaseId,
            name: String(item.name || 'Unnamed item'),
            categoryId: item.categoryId || 'supermarket',
            boughtBy: item.boughtBy || item.updatedBy || 'Family Member',
            boughtByEmail: item.boughtByEmail || '',
            boughtByPhoto: item.boughtByPhoto || null,
            boughtAt,
            deviceId: item.boughtFromDeviceId || item.deviceId || '',
            deviceLabel: item.boughtFromDeviceLabel || item.deviceLabel || ''
        });
    });
    return [...records.values()].sort((a, b) => b.boughtAt - a.boughtAt);
}
