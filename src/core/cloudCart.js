function getItemVersion(item) {
    return Number(item?.updatedAt || item?.createdAt || item?.boughtAt || item?.id || 0) || 0;
}

export function mergeCloudItems(remoteItems = [], localItems = [], deleteIds = []) {
    // Merge by item version first, then apply deletion tombstones last so an
    // offline delete cannot be resurrected by an older room snapshot.
    const merged = new Map();
    remoteItems.filter(Boolean).forEach(item => merged.set(String(item.id), item));
    localItems.filter(Boolean).forEach(item => {
        const key = String(item.id);
        const remote = merged.get(key);
        if (!remote || getItemVersion(item) >= getItemVersion(remote)) merged.set(key, item);
    });
    deleteIds.forEach(id => merged.delete(String(id)));
    return [...merged.values()].sort((a, b) => Number(a.id || 0) - Number(b.id || 0));
}
