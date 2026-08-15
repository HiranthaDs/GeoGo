import { CATEGORIES } from '../config/constants.js';

/**
 * Advanced Brain Module for Geo Go
 * Provides smart suggestions and auto-categorization for items to make the shopping experience seamless.
 */

// Simple keyword mapping for auto-categorization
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
 * Predicts the best category for a given item name using AI-like keyword mapping.
 * @param {string} itemName - The name of the item.
 * @returns {string} The ID of the predicted category, or 'supermarket' as a default fallback.
 */
export function predictCategory(itemName) {
    if (!itemName || typeof itemName !== 'string') return 'supermarket';
    
    const lowerName = itemName.toLowerCase().trim();
    
    for (const [categoryId, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
        for (const keyword of keywords) {
            // Check if the item name contains the keyword as a whole word or a strong substring
            const regex = new RegExp(`\\b${keyword}\\b`, 'i');
            if (regex.test(lowerName)) {
                // Ensure the category actually exists in our constants
                const exists = CATEGORIES.some(c => c.id === categoryId);
                return exists ? categoryId : 'supermarket';
            }
        }
    }
    
    return 'supermarket'; // default fallback
}

/**
 * Recommends items based on past purchase history that are NOT currently active in the list.
 * Identifies items frequently bought, especially those not bought recently (restock candidates).
 * @param {Array} activityRecords - Array of past activity or purchase records.
 * @param {Array} activeItems - Array of currently active (not completed) items in the shopping list.
 * @returns {Array} List of recommended item names.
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
        // We only care about items from past activity
        const itemName = (record.itemName || record.name || '').toLowerCase().trim();
        if (!itemName) return;

        // If it's already on the active list, don't recommend it
        if (activeItemNames.has(itemName)) return;

        purchaseCounts[itemName] = (purchaseCounts[itemName] || 0) + 1;
        const time = record.at || record.boughtAt || 0;
        if (time > (lastBought[itemName] || 0)) {
            lastBought[itemName] = time;
        }
    });

    const now = Date.now();
    const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

    // Filter to items bought multiple times, and not bought very recently
    const recommendations = Object.keys(purchaseCounts).filter(itemName => {
        const count = purchaseCounts[itemName];
        const timeSinceLastBought = now - (lastBought[itemName] || now);
        
        // Suggest if bought at least twice AND hasn't been bought in the last 3 days
        // Or if it's bought VERY frequently (>4 times)
        return (count >= 2 && timeSinceLastBought > THREE_DAYS_MS) || count > 4;
    });

    // Sort by most frequently purchased
    recommendations.sort((a, b) => purchaseCounts[b] - purchaseCounts[a]);

    // Return top 5 suggestions capitalized nicely
    return recommendations.slice(0, 5).map(name => name.charAt(0).toUpperCase() + name.slice(1));
}
