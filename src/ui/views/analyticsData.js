const DAY_MS = 24 * 60 * 60 * 1000;

export const ANALYTICS_RANGES = Object.freeze([
    { id: '7d', label: '7 days' },
    { id: '30d', label: '30 days' },
    { id: '90d', label: '90 days' },
    { id: 'year', label: 'This year' },
    { id: 'all', label: 'All time' }
]);

function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function endOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

function addDays(date, amount) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount);
}

function dayKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function monthKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function daysBetween(start, end) {
    // Compare calendar dates in UTC so daylight-saving shifts do not add/drop a day.
    const utcStart = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
    const utcEnd = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
    return Math.max(1, Math.round((utcEnd - utcStart) / DAY_MS) + 1);
}

function asDate(value) {
    // History can come from memory, Firestore Timestamp values, or serialized storage.
    if (value instanceof Date) return new Date(value.getTime());
    if (value && typeof value.toDate === 'function') return value.toDate();
    if (value && Number.isFinite(value.seconds)) {
        return new Date((value.seconds * 1000) + Math.floor((value.nanoseconds || 0) / 1e6));
    }
    if (value == null || value === '') return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function cleanLabel(value, fallback) {
    const label = String(value ?? '').trim();
    return label || fallback;
}

export function normalizeAnalyticsRecords(records, categories = []) {
    const categoryById = new Map(categories.map(category => [String(category.id), category.name]));
    const defaultCategory = categories[0]?.name || 'Uncategorised';

    return (Array.isArray(records) ? records : [])
        .map((record, index) => {
            const purchasedAt = asDate(record?.boughtAt);
            if (!purchasedAt || Number.isNaN(purchasedAt.getTime())) return null;

            const categoryId = record?.categoryId == null ? '' : String(record.categoryId);
            return {
                id: record?.id || `${purchasedAt.getTime()}-${index}`,
                name: cleanLabel(record?.name, 'Unnamed item'),
                buyer: cleanLabel(record?.boughtBy, 'Unknown shopper'),
                buyerEmail: String(record?.boughtByEmail || '').trim().toLowerCase(),
                buyerPhoto: record?.boughtByPhoto || null,
                categoryId,
                category: categoryById.get(categoryId) || defaultCategory,
                deviceId: String(record?.deviceId || ''),
                deviceLabel: cleanLabel(record?.deviceLabel, 'Unknown device'),
                purchasedAt,
                timestamp: purchasedAt.getTime()
            };
        })
        .filter(Boolean)
        .sort((a, b) => b.timestamp - a.timestamp);
}

function getPeriodBounds(range, now, records) {
    const today = startOfDay(now);
    let start;

    if (range === '7d') start = addDays(today, -6);
    else if (range === '90d') start = addDays(today, -89);
    else if (range === 'year') start = new Date(today.getFullYear(), 0, 1);
    else if (range === 'all') start = records.length ? startOfDay(records[records.length - 1].purchasedAt) : today;
    else start = addDays(today, -29);

    return { start, end: endOfDay(now) };
}

function countValues(records, selector) {
    const counts = new Map();
    records.forEach(record => {
        const value = selector(record);
        counts.set(value, (counts.get(value) || 0) + 1);
    });
    return [...counts.entries()]
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function buildTrend(records, start, end, range) {
    const durationDays = daysBetween(start, end);

    // Long ranges use monthly buckets to keep chart density and rendering bounded.
    if (range === 'year' || (range === 'all' && durationDays > 62)) {
        const buckets = [];
        const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
        const finalMonth = new Date(end.getFullYear(), end.getMonth(), 1);

        while (cursor <= finalMonth) {
            buckets.push({
                key: monthKey(cursor),
                label: cursor.toLocaleDateString(undefined, {
                    month: 'short',
                    year: range === 'all' && cursor.getFullYear() !== end.getFullYear() ? '2-digit' : undefined
                }),
                count: 0
            });
            cursor.setMonth(cursor.getMonth() + 1);
        }

        const bucketMap = new Map(buckets.map(bucket => [bucket.key, bucket]));
        records.forEach(record => {
            const bucket = bucketMap.get(monthKey(record.purchasedAt));
            if (bucket) bucket.count += 1;
        });
        return { labels: buckets.map(bucket => bucket.label), values: buckets.map(bucket => bucket.count), unit: 'month' };
    }

    const buckets = [];
    for (let cursor = new Date(start); cursor <= end; cursor = addDays(cursor, 1)) {
        buckets.push({
            key: dayKey(cursor),
            label: cursor.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
            count: 0
        });
    }
    const bucketMap = new Map(buckets.map(bucket => [bucket.key, bucket]));
    records.forEach(record => {
        const bucket = bucketMap.get(dayKey(record.purchasedAt));
        if (bucket) bucket.count += 1;
    });
    return { labels: buckets.map(bucket => bucket.label), values: buckets.map(bucket => bucket.count), unit: 'day' };
}

function calculateLongestStreak(records) {
    const activeDays = [...new Set(records.map(record => dayKey(record.purchasedAt)))].sort();
    if (!activeDays.length) return 0;

    let longest = 1;
    let current = 1;
    for (let index = 1; index < activeDays.length; index += 1) {
        // Noon avoids local-time boundary anomalies when stepping a date-only key.
        const previous = new Date(`${activeDays[index - 1]}T12:00:00`);
        const expected = dayKey(addDays(previous, 1));
        if (activeDays[index] === expected) {
            current += 1;
            longest = Math.max(longest, current);
        } else {
            current = 1;
        }
    }
    return longest;
}

function calculatePreviousTotal(records, start, end) {
    const durationDays = daysBetween(start, end);
    const previousEnd = new Date(start.getTime() - 1);
    const previousStart = addDays(startOfDay(start), -durationDays);
    return records.filter(record => record.timestamp >= previousStart.getTime() && record.timestamp <= previousEnd.getTime()).length;
}

function getDayPart(hour) {
    if (hour < 6) return 'Overnight';
    if (hour < 12) return 'Morning';
    if (hour < 17) return 'Afternoon';
    if (hour < 21) return 'Evening';
    return 'Night';
}

export function buildAnalyticsModel(records, range = '30d', nowValue = new Date()) {
    const now = asDate(nowValue) || new Date();
    // Range IDs can originate in DOM datasets; keep model inputs on the known set.
    const safeRange = ANALYTICS_RANGES.some(option => option.id === range) ? range : '30d';
    const { start, end } = getPeriodBounds(safeRange, now, records);
    const futureCutoff = end.getTime();
    const filtered = records.filter(record => record.timestamp >= start.getTime() && record.timestamp <= futureCutoff);
    const durationDays = daysBetween(start, end);
    const previousTotal = safeRange === 'all' ? null : calculatePreviousTotal(records, start, end);
    const categoryCounts = countValues(filtered, record => record.category);
    const buyerCounts = countValues(filtered, record => record.buyer);
    const itemCounts = countValues(filtered, record => record.name);
    const weekdayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const weekdayValues = Array(7).fill(0);
    const dayPartCounts = new Map();

    filtered.forEach(record => {
        weekdayValues[(record.purchasedAt.getDay() + 6) % 7] += 1;
        const dayPart = getDayPart(record.purchasedAt.getHours());
        dayPartCounts.set(dayPart, (dayPartCounts.get(dayPart) || 0) + 1);
    });

    const activeDays = new Set(filtered.map(record => dayKey(record.purchasedAt))).size;
    const topDayIndex = weekdayValues.indexOf(Math.max(...weekdayValues));
    const busiestPeriod = [...dayPartCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    const itemDetails = itemCounts.slice(0, 10).map(item => {
        const matches = filtered.filter(record => record.name === item.label);
        return {
            ...item,
            share: filtered.length ? (item.count / filtered.length) * 100 : 0,
            category: matches[0]?.category || 'Uncategorised',
            lastPurchasedAt: matches[0]?.purchasedAt || null
        };
    });

    const changePercent = previousTotal == null || previousTotal === 0
        ? null
        : ((filtered.length - previousTotal) / previousTotal) * 100;

    return {
        range: safeRange,
        rangeLabel: ANALYTICS_RANGES.find(option => option.id === safeRange)?.label || '30 days',
        start,
        end,
        records: filtered,
        total: filtered.length,
        previousTotal,
        changePercent,
        durationDays,
        activeDays,
        dailyAverage: filtered.length / durationDays,
        weeklyAverage: (filtered.length / durationDays) * 7,
        activeBuyers: buyerCounts.length,
        longestStreak: calculateLongestStreak(filtered),
        consistency: durationDays ? (activeDays / durationDays) * 100 : 0,
        topCategory: categoryCounts[0] || null,
        topBuyer: buyerCounts[0] || null,
        topItem: itemCounts[0] || null,
        busiestDay: filtered.length ? { label: weekdayLabels[topDayIndex], count: weekdayValues[topDayIndex] } : null,
        busiestPeriod: busiestPeriod ? { label: busiestPeriod[0], count: busiestPeriod[1] } : null,
        trend: buildTrend(filtered, start, end, safeRange),
        categories: categoryCounts,
        buyers: buyerCounts,
        items: itemDetails,
        weekdays: { labels: weekdayLabels, values: weekdayValues },
        recent: filtered.slice(0, 8)
    };
}

function escapeCsvValue(value) {
    const stringValue = String(value ?? '');
    return /[",\r\n]/.test(stringValue) ? `"${stringValue.replace(/"/g, '""')}"` : stringValue;
}

export function buildAnalyticsCsv(records) {
    const rows = [['Item', 'Category', 'Purchased by', 'Device', 'Purchased at']];
    records.forEach(record => {
        rows.push([
            record.name,
            record.category,
            record.buyer,
            cleanLabel(record?.deviceLabel, 'Unknown device'),
            record.purchasedAt.toISOString()
        ]);
    });
    return rows.map(row => row.map(escapeCsvValue).join(',')).join('\r\n');
}
