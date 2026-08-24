import {
    ArrowRight,
    CalendarCheck,
    CalendarDays,
    CalendarRange,
    CalendarX2,
    ChartColumn,
    ChartNoAxesColumnIncreasing,
    ChartNoAxesCombined,
    ChartPie,
    ChartSpline,
    Check,
    CircleCheck,
    ChevronDown,
    ChevronRight,
    CircleHelp,
    CirclePlay,
    Clock,
    CloudAlert,
    CloudCog,
    Compass,
    createElement,
    DatabaseZap,
    Download,
    ExternalLink,
    Flame,
    Gauge,
    History,
    Info,
    LayoutDashboard,
    Lightbulb,
    LocateFixed,
    LocateOff,
    LogOut,
    ListFilter,
    MapPin,
    Navigation,
    Package,
    Plus,
    Radar,
    RadioTower,
    RefreshCw,
    Route,
    Search,
    SearchX,
    Settings,
    Share,
    Shapes,
    ShoppingBag,
    ShoppingBasket,
    ShoppingCart,
    Speech,
    Store,
    Trash2,
    Trophy,
    User,
    UserMinus,
    UserPlus,
    Users,
    VolumeX,
    X
} from 'lucide';

const ICONS = {
    add: Plus,
    arrow_forward: ArrowRight,
    bar_chart: ChartNoAxesColumnIncreasing,
    calendar_month: CalendarDays,
    category: Shapes,
    check: Check,
    check_circle: CircleCheck,
    chevron_right: ChevronRight,
    expand_more: ChevronDown,
    close: X,
    cloud_alert: CloudAlert,
    cloud_sync: CloudCog,
    dashboard: LayoutDashboard,
    data_alert: DatabaseZap,
    date_range: CalendarRange,
    delete: Trash2,
    directions: Navigation,
    donut_large: ChartPie,
    download: Download,
    event_available: CalendarCheck,
    event_busy: CalendarX2,
    explore: Compass,
    filter_alt_off: ListFilter,
    group: Users,
    groups: Users,
    history: History,
    history_toggle_off: History,
    info: Info,
    insert_chart: ChartColumn,
    inventory_2: Package,
    leaderboard: Trophy,
    local_fire_department: Flame,
    local_mall: ShoppingBag,
    location_on: MapPin,
    monitoring: ChartSpline,
    my_location: LocateFixed,
    location_disabled: LocateOff,
    logout: LogOut,
    open_in_new: ExternalLink,
    person: User,
    person_add: UserPlus,
    person_remove: UserMinus,
    play_circle: CirclePlay,
    query_stats: ChartSpline,
    radar: Radar,
    record_voice_over: Speech,
    refresh: RefreshCw,
    route: Route,
    schedule: Clock,
    search: Search,
    search_off: SearchX,
    settings: Settings,
    ios_share: Share,
    shopping_bag: ShoppingBag,
    shopping_basket: ShoppingBasket,
    shopping_cart: ShoppingCart,
    show_chart: ChartNoAxesCombined,
    speed: Gauge,
    storefront: Store,
    tips_and_updates: Lightbulb,
    trophy: Trophy,
    undo: RefreshCw,
    voice_over_off: VolumeX,
    wifi_tethering: RadioTower
};

const ICON_SELECTOR = '.material-symbols-outlined';
let iconObserver = null;

function getPendingIconName(element) {
    // A later textContent write can sit beside an already-rendered SVG; prefer that text.
    const rawText = [...element.childNodes]
        .filter(node => node.nodeType === Node.TEXT_NODE)
        .map(node => node.textContent)
        .join('')
        .trim();
    return rawText || element.dataset.iconName || '';
}

function renderIcon(element) {
    if (!(element instanceof HTMLElement)) return;
    const alreadyRendered = element.firstElementChild?.classList.contains('geo-icon');
    const name = getPendingIconName(element);
    // Ignore observer callbacks caused by our own SVG replacement.
    if (alreadyRendered && ![...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())) return;

    const fallback = !ICONS[name];
    const iconNode = ICONS[name] || CircleHelp;
    const svg = createElement(iconNode, {
        class: 'geo-icon',
        width: '1em',
        height: '1em',
        'stroke-width': '2',
        'aria-hidden': 'true',
        focusable: 'false'
    });

    element.dataset.iconName = name;
    element.dataset.iconFallback = String(fallback);
    element.dataset.iconRendered = 'true';
    element.replaceChildren(svg);
}

export function hydrateIcons(root = document) {
    if (root instanceof Element && root.matches(ICON_SELECTOR)) renderIcon(root);
    root.querySelectorAll?.(ICON_SELECTOR).forEach(renderIcon);
}

export function initializeIconSystem() {
    hydrateIcons(document);
    if (iconObserver || !document.body) return;

    // Router renders and live status updates add icons after initial hydration.
    iconObserver = new MutationObserver(mutations => {
        const iconsToRefresh = new Set();
        mutations.forEach(mutation => {
            const targetIcon = mutation.target instanceof Element
                ? mutation.target.closest(ICON_SELECTOR)
                : mutation.target.parentElement?.closest(ICON_SELECTOR);
            if (targetIcon) iconsToRefresh.add(targetIcon);

            mutation.addedNodes.forEach(node => {
                if (node instanceof Element) {
                    if (node.matches(ICON_SELECTOR)) iconsToRefresh.add(node);
                    node.querySelectorAll?.(ICON_SELECTOR).forEach(icon => iconsToRefresh.add(icon));
                }
            });
        });
        iconsToRefresh.forEach(renderIcon);
    });
    iconObserver.observe(document.body, { childList: true, subtree: true });
}
