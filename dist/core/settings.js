export const DEFAULT_SETTINGS = {
    brandName: '',
    contactLine: '',
    markupPercent: 0,
    priceTiers: [],
    roundingStep: 100,
    currencySymbol: '₦',
    postingEnabled: true,
    postToStatus: false,
    dailyCap: 40,
    gapMinSec: 45,
    gapMaxSec: 120,
    quietStart: 23,
    quietEnd: 6,
    autoApproveMaxPending: 30,
    intakeStatusDm: false,
    captionHeader: '',
    captionFooter: '',
    watermarkEnabled: false,
    aiMode: 'off',
    aiReplyInGroups: true,
    aiReplyToStatus: true,
    aiAwayDelaySec: 90,
    aiOwnerQuietMin: 30,
    aiDailyCap: 150,
    hoursStart: 8,
    hoursEnd: 21,
    shopInfo: '',
    aiInstructions: '',
    aiAudience: 'shop',
    aiTakeOrders: true,
    deliveryFee: 0,
    paymentInfo: '',
    orderUpdates: true,
    summaryEnabled: true,
    summaryHour: 20,
    broadcastEnabled: false,
    broadcastDailyCap: 50,
};
export async function getSettings(ctx) {
    const saved = await ctx.store('settings').get('main');
    return { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
}
export async function updateSettings(ctx, patch) {
    await ctx.store('settings').patch('main', patch);
}
