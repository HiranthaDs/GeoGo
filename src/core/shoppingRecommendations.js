import { CATEGORIES } from '../config/constants.js';

// Deterministic keyword matching keeps category suggestions fast and available offline.
const CATEGORY_KEYWORDS = {
    'bakery': ['bread', 'bun', 'cake', 'pastry', 'pie', 'croissant', 'bagel', 'muffin', 'toast'],
    'dairy': ['milk', 'cheese', 'butter', 'yogurt', 'cream', 'paneer', 'curd', 'ghee'],
    'butcher': ['meat', 'chicken', 'beef', 'pork', 'lamb', 'sausage', 'bacon', 'ham'],
    'seafood': ['fish', 'salmon', 'tuna', 'shrimp', 'prawn', 'crab', 'squid'],
    'greengrocer': ['apple', 'banana', 'orange', 'grape', 'tomato', 'potato', 'onion', 'carrot', 'vegetable', 'fruit', 'lemon', 'garlic', 'ginger'],
    'pharmacy': ['medicine', 'pill', 'panadol', 'paracetamol', 'vitamin', 'plaster', 'bandage', 'syrup', 'cough'],
    'electronics': ['cable', 'charger', 'battery', 'phone', 'laptop', 'mouse', 'keyboard'],
    'clothes': ['shirt', 'pant', 't-shirt', 'dress', 'sock', 'jacket', 'hat'],
    'stationery': ['pen', 'pencil', 'paper', 'notebook', 'eraser', 'marker', 'stapler'],
    'pet': ['dog', 'cat', 'pet food', 'bone', 'kibble', 'litter'],
    'beverages': ['water', 'juice', 'soda', 'coke', 'pepsi', 'beer', 'wine', 'drink', 'tea', 'coffee'],
    'alcohol': ['beer', 'wine', 'vodka', 'whiskey', 'rum', 'gin', 'liquor'],
    'cosmetics': ['makeup', 'lipstick', 'shampoo', 'soap', 'lotion', 'cream', 'perfume']
};

/**
 * Predicts the best category for an item using local keyword matching.
 * @param {string} itemName - The name of the item.
 * @returns {string} The predicted category ID, or supermarket as a fallback.
 */
export function predictCategory(itemName) {
    if (!itemName || typeof itemName !== 'string') return 'supermarket';

    const lowerName = itemName.toLowerCase().trim();

    for (const [categoryId, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
        for (const keyword of keywords) {
            const regex = new RegExp(`\\b${keyword}\\b`, 'i');
            if (regex.test(lowerName)) {
                const exists = CATEGORIES.some(category => category.id === categoryId);
                return exists ? categoryId : 'supermarket';
            }
        }
    }

    return 'supermarket';
}

/**
 * Recommends frequently purchased items that are not on the active list.
 * @param {Array} activityRecords - Past activity or purchase records.
 * @param {Array} activeItems - Active shopping-list items.
 * @returns {Array} Up to five recommended item names.
 */
export function getSmartRecommendations(activityRecords = [], activeItems = []) {
    if (!Array.isArray(activityRecords) || activityRecords.length === 0) return [];

    const activeItemNames = new Set(
        (Array.isArray(activeItems) ? activeItems : [])
            .map(item => item?.name?.toLowerCase().trim())
            .filter(Boolean)
    );

    const purchaseCounts = {};
    const lastBought = {};

    activityRecords.forEach(record => {
        const itemName = (record.itemName || record.name || '').toLowerCase().trim();
        if (!itemName || activeItemNames.has(itemName)) return;

        purchaseCounts[itemName] = (purchaseCounts[itemName] || 0) + 1;
        const time = record.at || record.boughtAt || 0;
        if (time > (lastBought[itemName] || 0)) lastBought[itemName] = time;
    });

    const now = Date.now();
    const threeDays = 3 * 24 * 60 * 60 * 1000;
    const recommendations = Object.keys(purchaseCounts).filter(itemName => {
        const count = purchaseCounts[itemName];
        const timeSinceLastPurchase = now - (lastBought[itemName] || now);
        return (count >= 2 && timeSinceLastPurchase > threeDays) || count > 4;
    });

    recommendations.sort((left, right) => purchaseCounts[right] - purchaseCounts[left]);
    return recommendations.slice(0, 5).map(name => name.charAt(0).toUpperCase() + name.slice(1));
}
