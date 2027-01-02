import { approveItems } from '../core/approve.js';
import { getLogo, removeLogo, saveLogo } from '../core/branding.js';
import { config } from '../config.js';
import { countByStatus, getProduct, listProducts, saveProduct } from '../core/catalog.js';
import { deleteStoredMedia } from '../core/mediaStore.js';
import { queueSummary } from '../core/publisher.js';
import { definePlugin } from '../core/plugin.js';
import { renderProduct } from '../core/render.js';
import { getSettings, updateSettings } from '../core/settings.js';
import { addPerson, normalizePhone, getVendor, listVendors, removeVendor, saveVendor } from '../core/vendors.js';
import { applyTemplate, validateTemplate } from '../lib/captionTemplate.js';
import { inQuietHours } from '../lib/postingPolicy.js';
import { formatMoney } from '../lib/pricingEngine.js';
import { nextLocalHour, whenText } from '../lib/schedule.js';
import { appCtxFrom, askImage, askNumber, askText, askValue, back, go, replace, runApp, stay } from '../ui/appUi.js';
import { aiScreens } from '../ui/aiScreens.js';
import { groupScreens } from '../ui/groupPicker.js';
import { listLeads } from '../core/leads.js';
import { listOrders } from '../core/orders.js';
import { businessScreens } from '../ui/businessScreens.js';
import { publishScreens } from '../ui/publishScreens.js';
/** The reseller's dashboard: items from vendors, vendor groups, and settings. Numbered, in their own chat. */
const PAGE = 6;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const screens = {
    ...publishScreens,
    ...aiScreens,
    ...groupScreens,
    ...businessScreens,
    // ── home ──────────────────────────────────────────────────────────────────
    home: {
        async view({ ctx }) {
            const [s, counts, vendors, q, leads, open] = await Promise.all([getSettings(ctx), countByStatus(ctx), listVendors(ctx), queueSummary(ctx), listLeads(ctx, { open: true }), listOrders(ctx, { status: ['pending', 'paid'] })]);
            return {
                title: s.brandName || 'Reseller dashboard',
                subtitle: 'Control panel',
                text: [
                    `Status: ${ctx.online ? '✅ connected' : '⚠️ reconnecting'}`,
                    `Vendor groups: ${vendors.length} · New items: ${counts.new} · Posted: ${counts.posted}`,
                    `Posting: ${q.enabled ? '✅ on' : '⏸️ paused'} · today ${q.sentToday}/${q.limitToday} · ${q.pending} in queue${q.failed ? ` · ❌ ${q.failed} failed` : ''}`,
                    `AI care: ${s.aiMode === 'off' ? '⏸️ off' : `✅ ${s.aiMode}`}${leads.length ? ` · 🙋 ${leads.length} lead${leads.length === 1 ? '' : 's'}` : ''}`,
                    `Orders: ${open.length ? `🧾 ${open.length} open` : 'none open'}`,
                    `${s.priceTiers.length ? `Price bands: ${s.priceTiers.length}` : `Default markup: ${s.markupPercent}%`} · Contact line: ${s.contactLine || '_not set_'}`,
                ].join('\n'),
                options: [
                    { label: `📦 Items (${counts.new} new)`, value: 'items', description: 'Review what vendors posted' },
                    { label: `🧾 Orders${open.length ? ` (${open.length} open)` : ''}`, value: 'orders', description: 'Customers who ordered' },
                    { label: '📣 Posting', value: 'posting', description: 'Where to post, queue, limits, kill switch' },
                    { label: '🤖 AI customer care', value: 'ai', description: 'Answers customers, takes orders' },
                    { label: '🏪 Vendor groups', value: 'vendors', description: 'Sources, markup per vendor' },
                    { label: '🛍️ Shop tools', value: 'shop', description: 'Stock, reports, broadcast list' },
                    { label: '⚙️ Settings', value: 'settings', description: 'Brand, prices, delivery, payment' },
                    { label: '🔄 Refresh', value: 'refresh' },
                ],
            };
        },
        select: (value) => {
            switch (value) {
                case 'items': return go('items', { page: 0 });
                case 'orders': return go('orders', { tab: 'open', page: 0 });
                case 'posting': return go('posting');
                case 'ai': return go('ai');
                case 'vendors': return go('vendors');
                case 'shop': return go('shop');
                case 'settings': return go('settings');
                default: return stay();
            }
        },
    },
    // ── items ─────────────────────────────────────────────────────────────────
    items: {
        async view({ ctx }, params) {
            const [settings, all] = await Promise.all([getSettings(ctx), listProducts(ctx, { status: 'new' })]);
            const pages = Math.max(1, Math.ceil(all.length / PAGE));
            const page = Math.min(Math.max(0, params.page), pages - 1);
            const options = [];
            for (const p of all.slice(page * PAGE, page * PAGE + PAGE)) {
                const r = renderProduct(p, settings, await getVendor(ctx, p.vendorChatId));
                const label = r.cost !== null && r.price !== null ? `${formatMoney(r.cost, settings.currencySymbol)} → ${formatMoney(r.price, settings.currencySymbol)}` : '⚠️ no price found';
                const notes = [p.duplicateOf ? '⚠️ same photo as another item' : '', p.needsReview && r.price !== null ? '⚠️ check the price' : `${p.media.length} photo/video${p.media.length === 1 ? '' : 's'}`].filter(Boolean);
                options.push({ label: `${p.duplicateOf ? '⚠️ ' : ''}${label} · ${cut(p.vendorName, 18)}`, value: `p:${p.id}`, description: notes.join(' · ') });
            }
            if (page > 0)
                options.push({ label: '⬅️ Previous page', value: `page:${page - 1}`, description: '' });
            if (page < pages - 1)
                options.push({ label: '➡️ Next page', value: `page:${page + 1}`, description: '' });
            if (all.length > 0)
                options.push({ label: '✅ Approve all (sure prices only)', value: 'approveall', description: 'Up to 20 at a time' });
            return {
                title: 'New items',
                text: all.length ? `Page ${page + 1} of ${pages} · ${all.length} waiting. Format: vendor price → your price.` : 'Nothing new yet. Add a vendor group under Vendor groups, then new posts show up here.',
                options,
            };
        },
        select(value) {
            if (value.startsWith('page:'))
                return replace('items', { page: Number(value.slice(5)) });
            if (value.startsWith('p:'))
                return go('item', { id: value.slice(2) });
            if (value === 'approveall')
                return go('approveall');
            return stay();
        },
    },
    item: {
        async view({ ctx }, params) {
            const p = await getProduct(ctx, params.id);
            if (!p)
                return { title: 'Item', text: 'This item is gone.', options: [] };
            const settings = await getSettings(ctx);
            const r = renderProduct(p, settings, await getVendor(ctx, p.vendorChatId));
            const dup = p.duplicateOf ? await getProduct(ctx, p.duplicateOf) : null;
            const sym = settings.currencySymbol;
            const photos = p.media.filter((m) => m.type === 'image').length;
            const videos = p.media.length - photos;
            const options = [
                { label: '✅ Approve and post', value: 'approve', description: 'Queued, posted gradually' },
                { label: '💰 Set my own price', value: 'price' },
                ...(p.manualPrice !== null ? [{ label: '↩️ Use my markup again', value: 'auto' }] : []),
                { label: '🚫 Ignore', value: 'ignore', description: 'Hide this item' },
                { label: '🕒 Approve for a set hour', value: 'schedule', description: 'Post it from a time you pick, e.g. 6pm' },
            ];
            return {
                title: `${p.vendorName}`,
                text: [
                    `📷 ${photos} photo${photos === 1 ? '' : 's'}${videos ? ` · 🎥 ${videos} video${videos === 1 ? '' : 's'}` : ''}${p.reposts ? ` · re-posted ${p.reposts}×` : ''}`,
                    r.cost !== null && r.price !== null ? `Cost ${formatMoney(r.cost, sym)} → you sell at ${formatMoney(r.price, sym)}${p.manualPrice !== null ? ' (your price)' : ''}` : '⚠️ No price found in this post. Set your own price.',
                    [
                        p.needsReview && r.price !== null ? '⚠️ I wasn’t sure about this price, please check it.' : '',
                        dup ? `⚠️ This photo looks the same as an item from *${dup.vendorName}* (${dup.status}). Approve it only if you mean to sell the same product again.` : '',
                    ].filter(Boolean).join('\n'),
                    '',
                    '*What your customers will see:*',
                    cut(r.caption || '(no caption)', 700),
                ].filter((x, i) => x !== '' || i === 2).join('\n'),
                options,
            };
        },
        async select(value, app, params) {
            const p = await getProduct(app.ctx, params.id);
            if (!p)
                return back();
            switch (value) {
                case 'approve': {
                    const r = await approveItems(app.ctx, [p.id]);
                    app.notice = r.queuedItems
                        ? '✅ Approved and queued. I’ll post it gradually.'
                        : r.noTargets
                            ? '✅ Approved. But you haven’t chosen where to post yet: Posting → Groups to post to.'
                            : '✅ Approved.';
                    return back();
                }
                case 'schedule': {
                    const hour = await askNumber(app, 'From which hour should it go out? (0 to 23, your local time: 18 means 6pm)', 0, 23);
                    if (hour === null)
                        return stay('Cancelled.');
                    const s = await getSettings(app.ctx);
                    const at = nextLocalHour(Date.now(), config.timeZone, Math.round(hour));
                    const r = await approveItems(app.ctx, [p.id], { notBefore: at });
                    const quiet = inQuietHours(Math.round(hour), s.quietStart, s.quietEnd) ? ` That is inside your quiet hours (${s.quietStart}:00 to ${s.quietEnd}:00), so it will wait until they end.` : '';
                    app.notice = r.queuedItems
                        ? `🕒 Approved. It will be posted from ${whenText(at, Date.now(), config.timeZone)}, at your usual pace.${quiet}`
                        : r.noTargets
                            ? '✅ Approved. But you haven’t chosen where to post yet: Posting → Groups to post to.'
                            : '✅ Approved.';
                    return back();
                }
                case 'ignore':
                    p.status = 'ignored';
                    await saveProduct(app.ctx, p);
                    await deleteStoredMedia(app.ctx, p.id);
                    app.notice = '🚫 Ignored.';
                    return back();
                case 'price': {
                    const v = await askNumber(app, 'Your selling price for this item (a number, e.g. 15000):', 1, 1_000_000_000);
                    if (v === null)
                        return stay('Cancelled.');
                    p.manualPrice = v;
                    await saveProduct(app.ctx, p);
                    return stay('✅ Price set.');
                }
                case 'auto':
                    p.manualPrice = null;
                    await saveProduct(app.ctx, p);
                    return stay('↩️ Back to your markup.');
                default:
                    return stay();
            }
        },
    },
    // ── vendor groups ─────────────────────────────────────────────────────────
    vendors: {
        async view({ ctx }) {
            const all = await listVendors(ctx);
            const byNumber = (await getSettings(ctx)).intakeStatusDm;
            return {
                title: 'Vendor groups',
                text: all.length
                    ? 'Pick one to change its markup or remove it, or add more from your own group list.\nMost vendor groups are locked (only admins can post), so there is nothing to type in them.'
                    : 'No vendor groups yet.\nChoose ➕ Add vendor groups and pick them from your list of groups. Most vendor groups are locked, so there is nothing to type in them.',
                options: [
                    ...all.map((v) => ({ label: `🏪 ${cut(v.name, 30)}${v.enabled ? '' : ' (off)'}`, value: `v:${v.chatId}`, description: v.markupPercent !== null ? `markup ${v.markupPercent}%` : 'default markup' })),
                    { label: '➕ Add vendor groups', value: 'add', description: 'Pick them from your groups' },
                    ...(byNumber ? [{ label: '📲 Add a vendor by number', value: 'addperson', description: 'Their Status and direct messages' }] : []),
                ],
            };
        },
        async select(value, app) {
            if (value === 'add')
                return go('pickgroups', { mode: 'source', page: 0, q: '' });
            if (value.startsWith('v:'))
                return go('vendor', { chatId: value.slice(2) });
            if (value === 'addperson') {
                const phone = await askValue(app, {
                    prompt: 'Send the vendor’s phone number with the country code first, digits only. Example: 2348031234567',
                    hint: 'Use digits only, country code first (no 0 at the start), 8 to 15 digits. Or *cancel*.',
                    parse: (t) => normalizePhone(t),
                });
                if (phone === null)
                    return stay('Cancelled.');
                if (phone === app.ctx.tenant.number)
                    return stay('That is your own number.');
                const name = await askValue(app, { prompt: 'What do you call this vendor? (a short name, e.g. Ada Fabrics)', hint: 'Send a name of 2 to 40 characters, or *cancel*.', parse: (t) => (t.trim().length >= 2 && t.trim().length <= 40 ? t.trim() : null) });
                if (name === null)
                    return stay('Cancelled.');
                const v = await addPerson(app.ctx, phone, name);
                return stay(`✅ ${v.name} (+${phone}) added. Their Status posts and direct messages to you will appear under Items. Their direct messages are not answered by the assistant.`);
            }
            return stay();
        },
    },
    vendor: {
        async view({ ctx }, params) {
            const v = await getVendor(ctx, params.chatId);
            if (!v)
                return { title: 'Vendor', text: 'This vendor group was removed.', options: [] };
            const s = await getSettings(ctx);
            return {
                title: v.name,
                text: [
                    ...(v.kind === 'person' ? [`Source: Status posts and direct messages from +${v.phone}`] : []),
                    `Status: ${v.enabled ? '✅ importing' : '⏸️ off'}`,
                    `Markup: ${v.markupPercent !== null ? `${v.markupPercent}% (just for this vendor)` : `${s.markupPercent}% (your default)`}`,
                    `Watermark text removed: ${v.stripPhrases.length ? v.stripPhrases.map((x) => `“${cut(x, 24)}”`).join(', ') : 'none'}`,
                    `Auto-approve: ${v.autoApprove ? '🤖 ON: new items with a sure price are queued without asking' : 'off: you approve each item'}`,
                ].join('\n'),
                options: [
                    { label: '✏️ Markup for this vendor', value: 'markup', description: 'Send a number, or "default"' },
                    { label: v.enabled ? '⏸️ Stop importing' : '▶️ Start importing', value: 'toggle' },
                    { label: '🧼 Remove watermark text', value: 'strip', description: 'A slogan or name vendors add' },
                    ...(v.stripPhrases.length ? [{ label: '🧽 Clear watermark list', value: 'clearstrip' }] : []),
                    { label: `🤖 Auto-approve: ${v.autoApprove ? 'ON' : 'OFF'}`, value: 'auto', description: v.autoApprove ? 'New items with a sure price go straight to the queue' : 'Trust this vendor: skip approving each item' },
                    { label: '🗑️ Remove this vendor', value: 'remove' },
                ],
            };
        },
        async select(value, app, params) {
            const v = await getVendor(app.ctx, params.chatId);
            if (!v)
                return back();
            switch (value) {
                case 'markup': {
                    const n = await askValue(app, {
                        prompt: 'Markup % for this vendor (0 to 500), or send *default* to use your general markup.',
                        hint: 'Send a number between 0 and 500, or "default".',
                        parse: (t) => {
                            if (/^default$/i.test(t))
                                return 'default';
                            const x = Number(t.replace(/[%\s]/g, ''));
                            return Number.isFinite(x) && x >= 0 && x <= 500 ? x : null;
                        },
                    });
                    if (n === null)
                        return stay('Cancelled.');
                    await saveVendor(app.ctx, { ...v, markupPercent: n === 'default' ? null : n });
                    return stay(n === 'default' ? '✅ Using your default markup.' : `✅ Markup for this vendor: ${n}%.`);
                }
                case 'toggle':
                    await saveVendor(app.ctx, { ...v, enabled: !v.enabled });
                    return stay(v.enabled ? '⏸️ Stopped importing from this group.' : '▶️ Importing again.');
                case 'strip': {
                    const phrase = await askText(app, 'Send the exact text to remove from this vendor’s captions (e.g. their slogan):', 80);
                    if (!phrase)
                        return stay('Cancelled.');
                    await saveVendor(app.ctx, { ...v, stripPhrases: [...new Set([...v.stripPhrases, phrase])] });
                    return stay('✅ I’ll remove that text from now on.');
                }
                case 'clearstrip':
                    await saveVendor(app.ctx, { ...v, stripPhrases: [] });
                    return stay('🧽 Cleared.');
                case 'auto': {
                    const on = !v.autoApprove;
                    await saveVendor(app.ctx, { ...v, autoApprove: on });
                    const cap = (await getSettings(app.ctx)).autoApproveMaxPending;
                    return stay(on
                        ? `🤖 Auto-approve is ON for this vendor. From now on a new item whose price I read with confidence is queued and posted gradually (your daily limit, gaps and quiet hours still apply). If I am not sure of a price, or ${cap} items are already waiting, the item stays under New items for you.`
                        : '✋ Auto-approve is OFF: you approve each item again.');
                }
                case 'remove':
                    await removeVendor(app.ctx, v.chatId);
                    app.notice = '🗑️ Vendor removed.';
                    return back();
                default:
                    return stay();
            }
        },
    },
    // ── settings ──────────────────────────────────────────────────────────────
    settings: {
        async view({ ctx }) {
            const s = await getSettings(ctx);
            const logo = await getLogo(ctx);
            return {
                title: 'Settings',
                text: [
                    `Brand: ${s.brandName || '_not set_'}`,
                    `Contact line: ${s.contactLine || '_not set_'}`,
                    `Default markup: ${s.markupPercent}%`,
                    `Round prices up to: ${s.roundingStep ? formatMoney(s.roundingStep, s.currencySymbol) : 'no rounding'}`,
                    `Currency symbol: ${s.currencySymbol}`,
                    `Price bands: ${s.priceTiers.length ? `${s.priceTiers.length} set` : 'none'} · Delivery fee: ${s.deliveryFee ? formatMoney(s.deliveryFee, s.currencySymbol) : 'none'}`,
                ].join('\n'),
                options: [
                    { label: '🏷️ Brand name', value: 'brand', description: 'Shown on your dashboard' },
                    { label: '📞 Contact line', value: 'contact', description: 'Replaces the vendor’s number in captions' },
                    { label: '💹 Default markup %', value: 'markup', description: 'Added to vendor prices' },
                    { label: '🔢 Price rounding', value: 'rounding', description: 'e.g. always end in 00' },
                    { label: '💱 Currency symbol', value: 'currency', description: 'For prices with no symbol' },
                    { label: '📈 Price bands', value: 'tiers', description: s.priceTiers.length ? `${s.priceTiers.length} bands set` : 'A different % for cheap and expensive items' },
                    { label: '🚚 Delivery fee', value: 'delivery', description: s.deliveryFee ? formatMoney(s.deliveryFee, s.currencySymbol) : 'not charged' },
                    { label: '💳 Payment details', value: 'payment', description: s.paymentInfo ? 'saved (sent when an order is confirmed)' : 'Bank details for customers' },
                    { label: `🔔 Order updates: ${s.orderUpdates ? 'ON' : 'OFF'}`, value: 'updates', description: 'Tell customers when you mark paid / delivered' },
                    { label: `🧾 Daily summary: ${s.summaryEnabled ? 'ON' : 'OFF'}`, value: 'summary', description: 'Sent to you each evening' },
                    { label: '🕗 Summary hour', value: 'summaryhour', description: `after ${s.summaryHour}:00` },
                    { label: '📝 Caption header', value: 'header', description: s.captionHeader ? cut(s.captionHeader.replace(/\n/g, ' / '), 40) : 'A line above every post' },
                    { label: '📝 Caption footer', value: 'footer', description: s.captionFooter ? cut(s.captionFooter.replace(/\n/g, ' / '), 40) : 'A line below every post' },
                    { label: `📲 Status & DM vendors: ${s.intakeStatusDm ? 'ON' : 'OFF'}`, value: 'intake', description: s.intakeStatusDm ? 'Reading vendors you added by number' : 'Also read vendors’ Status and direct messages' },
                    { label: '🤖 Auto-approve limit', value: 'autolimit', description: `${s.autoApproveMaxPending} items waiting at most` },
                    { label: `🖼️ Logo watermark: ${s.watermarkEnabled && logo ? 'ON' : 'OFF'}`, value: 'watermark', description: logo ? `Your logo (${logo.width}×${logo.height}) on every photo you post` : 'Put your logo on every photo you post' },
                ],
            };
        },
        async select(value, app) {
            switch (value) {
                case 'brand': {
                    const v = await askText(app, 'What is your brand name?', 60);
                    if (v === null)
                        return stay('Cancelled.');
                    await updateSettings(app.ctx, { brandName: v });
                    return stay('✅ Brand name saved.');
                }
                case 'contact': {
                    const v = await askText(app, 'Send the contact line customers should see (e.g. "Order: 0801 234 5678"):', 120);
                    if (v === null)
                        return stay('Cancelled.');
                    await updateSettings(app.ctx, { contactLine: v });
                    return stay('✅ Contact line saved.');
                }
                case 'markup': {
                    const v = await askNumber(app, 'Default markup in percent (0 to 500). Example: 15', 0, 500);
                    if (v === null)
                        return stay('Cancelled.');
                    await updateSettings(app.ctx, { markupPercent: v });
                    return stay(`✅ Markup set to ${v}%.`);
                }
                case 'rounding':
                    return go('rounding');
                case 'tiers':
                    return go('tiers');
                case 'delivery': {
                    const v = await askNumber(app, 'Delivery fee added to delivered orders (0 for none).', 0, 1_000_000);
                    if (v === null)
                        return stay('Cancelled.');
                    await updateSettings(app.ctx, { deliveryFee: Math.round(v) });
                    return stay(v ? `✅ Delivery fee: ${formatMoney(Math.round(v), (await getSettings(app.ctx)).currencySymbol)}.` : '✅ No delivery fee.');
                }
                case 'payment': {
                    const v = await askText(app, 'Send your payment details (bank, account number, account name). They go to a customer when their order is confirmed. Max 300 characters. Send - to clear.', 300);
                    if (v === null)
                        return stay('Cancelled.');
                    await updateSettings(app.ctx, { paymentInfo: v === '-' ? '' : v });
                    return stay(v === '-' ? '🧹 Payment details cleared.' : '✅ Payment details saved.');
                }
                case 'updates': {
                    const cur = (await getSettings(app.ctx)).orderUpdates;
                    await updateSettings(app.ctx, { orderUpdates: !cur });
                    return stay(cur ? '🔕 Customers won’t be messaged when you update an order.' : '🔔 Customers will be told when you mark an order paid or delivered.');
                }
                case 'summary': {
                    const cur = (await getSettings(app.ctx)).summaryEnabled;
                    await updateSettings(app.ctx, { summaryEnabled: !cur });
                    return stay(cur ? '🧾 Daily summary off.' : '🧾 Daily summary on.');
                }
                case 'summaryhour': {
                    const v = await askNumber(app, 'Send the daily summary after which hour? (0 to 23, e.g. 20)', 0, 23);
                    if (v === null)
                        return stay('Cancelled.');
                    await updateSettings(app.ctx, { summaryHour: Math.round(v) });
                    return stay(`✅ Summary after ${Math.round(v)}:00.`);
                }
                case 'header':
                case 'footer': {
                    const key = value === 'header' ? 'captionHeader' : 'captionFooter';
                    const s = await getSettings(app.ctx);
                    const v = await askValue(app, {
                        prompt: `Send your caption ${value} (up to 5 lines, 200 characters). You can use {price}, {brand} and {contact}. Example: 🔥 NEW ARRIVAL\nOnly {price}. Send - to remove it.`,
                        hint: 'Use only {price}, {brand} and {contact}, at most 5 lines and 200 characters. Send - to remove it, or *cancel*.',
                        parse: (t) => { if (t.trim() === '-')
                            return ''; const c = validateTemplate(t); return c.ok ? c.value : null; },
                    });
                    if (v === null)
                        return stay('Cancelled.');
                    await updateSettings(app.ctx, { [key]: v });
                    if (!v)
                        return stay(`🧹 Caption ${value} removed.`);
                    const sample = applyTemplate(v, { price: formatMoney(15000, s.currencySymbol), brand: s.brandName || 'Your Brand', contact: s.contactLine || 'Order: 0801 234 5678' });
                    return stay(`✅ Saved. It will look like this:\n${sample}`);
                }
                case 'intake': {
                    const s = await getSettings(app.ctx);
                    await updateSettings(app.ctx, { intakeStatusDm: !s.intakeStatusDm });
                    return stay(!s.intakeStatusDm
                        ? '📲 ON. Now Vendor groups has “Add a vendor by number”. Only the people you add are read: their Status posts (WhatsApp only delivers a Status that someone has shared with you, usually when they have your number saved) and their direct messages to you. The assistant will not answer those vendors’ direct messages. Everyone else is ignored.'
                        : '📲 OFF. Status posts and direct messages are ignored again (vendors you added by number stay saved).');
                }
                case 'autolimit': {
                    const v = await askNumber(app, 'Auto-approve stops adding items once this many are waiting to be posted (1 to 200). Example: 30', 1, 200);
                    if (v === null)
                        return stay('Cancelled.');
                    await updateSettings(app.ctx, { autoApproveMaxPending: Math.round(v) });
                    return stay(`✅ Auto-approve will keep at most ${Math.round(v)} items waiting.`);
                }
                case 'watermark':
                    return go('watermark');
                case 'currency': {
                    const v = await askText(app, 'Send the currency symbol (e.g. ₦ or $ or GH₵):', 4);
                    if (v === null)
                        return stay('Cancelled.');
                    await updateSettings(app.ctx, { currencySymbol: v });
                    return stay(`✅ Currency symbol: ${v}`);
                }
                default:
                    return stay();
            }
        },
    },
    // ── logo watermark ────────────────────────────────────────────────────────
    watermark: {
        async view({ ctx }) {
            const s = await getSettings(ctx);
            const logo = await getLogo(ctx);
            return {
                title: 'Logo watermark',
                text: [
                    logo ? `Logo: ✅ saved (${logo.width}×${logo.height}, PNG)` : 'Logo: none saved yet.',
                    `Watermark on photos: ${s.watermarkEnabled && logo ? '✅ ON' : '⏸️ OFF'}`,
                    '',
                    'When it is ON, your logo is added to every PHOTO you post, in the bottom-right corner (about a fifth of the width). Videos are not changed. Send a PNG with a clear background for the best look; it is shrunk to fit 512×512.',
                ].join('\n'),
                options: [
                    { label: logo ? '📤 Change the logo photo' : '📤 Send the logo photo', value: 'logo' },
                    ...(logo ? [{ label: `🖼️ Watermark: ${s.watermarkEnabled ? 'ON' : 'OFF'}`, value: 'toggle', description: s.watermarkEnabled ? 'Tap to stop adding the logo' : 'Tap to add the logo to every photo' }] : []),
                    ...(logo ? [{ label: '🗑️ Remove the logo', value: 'remove' }] : []),
                ],
            };
        },
        async select(value, app) {
            switch (value) {
                case 'logo': {
                    const bytes = await askImage(app, 'Send your logo as a photo. A PNG with a clear background works best; it will be shrunk to fit 512×512.');
                    if (!bytes)
                        return stay('Cancelled. Nothing was changed.');
                    try {
                        const logo = await saveLogo(app.ctx, bytes);
                        await updateSettings(app.ctx, { watermarkEnabled: true });
                        return stay(`✅ Logo saved (${logo.width}×${logo.height}) and the watermark is ON. It will be added to the bottom-right corner of every photo you post from now on.`);
                    }
                    catch (err) {
                        return stay(`❌ ${err.message}. Send a normal photo (JPG or PNG) and try again.`);
                    }
                }
                case 'toggle': {
                    const s = await getSettings(app.ctx);
                    const on = !s.watermarkEnabled;
                    await updateSettings(app.ctx, { watermarkEnabled: on });
                    return stay(on ? '🖼️ Watermark ON: every photo you post gets your logo.' : '⏸️ Watermark OFF: photos go out untouched.');
                }
                case 'remove': {
                    const had = await removeLogo(app.ctx);
                    await updateSettings(app.ctx, { watermarkEnabled: false });
                    return stay(had ? '🗑️ Logo removed and the watermark is OFF.' : 'There was no logo saved.');
                }
                default:
                    return stay();
            }
        },
    },
    rounding: {
        view: () => ({
            title: 'Price rounding',
            text: 'Round every selling price UP to a multiple of:',
            options: [0, 50, 100, 500, 1000].map((n) => ({ label: n === 0 ? 'No rounding' : `${n}`, value: `r:${n}` })),
        }),
        async select(value, app) {
            if (!value.startsWith('r:'))
                return stay();
            const step = Number(value.slice(2));
            await updateSettings(app.ctx, { roundingStep: step });
            app.notice = step ? `✅ Prices round up to a multiple of ${step}.` : '✅ Rounding off.';
            return back();
        },
    },
};
export default definePlugin({
    name: 'menu',
    commands: [
        {
            name: 'menu',
            aliases: ['dashboard'],
            description: 'Open your dashboard',
            cooldownMs: 1_000,
            interactive: true,
            run: async (c) => {
                const app = appCtxFrom(c);
                // The dashboard shows private settings and needs typed replies, so it never runs in a group
                // or a customer chat. Typed from anywhere, it opens in the owner's own chat instead.
                if (!c.isOwnChat) {
                    app.chatId = c.ownChatId;
                    app.message = undefined;
                }
                await runApp(app, screens, 'home');
            },
        },
    ],
});
