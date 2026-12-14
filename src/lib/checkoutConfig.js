// Configuration for the Polar checkout flow.
//
// Each tier opens a Polar checkout link (Polar dashboard -> Catalog ->
// Checkout Links, one link per product, labelled "In-app: <plan>").
// Discount codes are allowed on all three, for beta and launch codes.
// The license key each product grants is mapped to its tier in
// electron/lib/license.cjs (POLAR.benefitToTier).

export const CHECKOUT_TIERS = [
  {
    id: 'monthly',
    label: 'Monthly',
    priceDisplay: '$7',
    cadence: 'per month',
    blurb: 'Try it for a month, cancel anytime.',
    checkoutUrl: 'https://buy.polar.sh/polar_cl_f7Dw6P1XP8xeH6w07Fa1MhOIHTLtolNOfNt8q2D3KbR',
  },
  {
    id: 'annual',
    label: 'Annual',
    priceDisplay: '$49',
    cadence: 'per year',
    blurb: 'The default — save 40% vs monthly.',
    badge: 'Most popular',
    checkoutUrl: 'https://buy.polar.sh/polar_cl_KQ668QOy67oZ2S5vB6LamhhaeOJm7QylpOJTe2FMJIv',
  },
  {
    id: 'lifetime',
    label: 'Lifetime',
    priceDisplay: '$149',
    cadence: 'one-time',
    blurb: 'Pay once, own forever. All features available at purchase + future updates of those features.',
    checkoutUrl: 'https://buy.polar.sh/polar_cl_eFikUcYB344SGqjF95S6qu7PomVmOCWc8wP7d4YOzDr',
  },
];

// Optional launch-window discount: when set, the lifetime card shows a
// strikethrough price + the discounted price. Set to null to disable.
export const LIFETIME_LAUNCH_DISCOUNT = {
  // strikethroughPrice: '$149',
  // discountedPrice:    '$99',
  // expiresAt:          '2026-08-01T00:00:00Z',   // ISO string; UI hides the offer past this date
};

// Polar's customer portal: customers sign in with their email to see
// their keys, manage devices, and cancel or update a subscription.
export const CUSTOMER_PORTAL_URL = 'https://polar.sh/plugr-app/portal';

export function isCheckoutConfigured() {
  return CHECKOUT_TIERS.some((t) => t.checkoutUrl && t.checkoutUrl.startsWith('http'));
}
