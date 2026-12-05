// Care v2 step 8 in the hub (docs/care-v2.md §2): "where can I get these?". The hub (not a
// pharmacy) asks every pharmacy's public `check_list` for the whole list, sorts the shops by
// distance from the patient's home, and gives three options: the nearest shop with
// everything, the nearest combination of shops that covers everything (which shop has
// which item), and a farther shop with everything.
import { HubData } from "./hub-data.js";
import { ProviderFinder } from "./provider-finder.js";

export class MedicineFinder {
  /**
   * :param api: The CareApi (call, safe, patient).
   * :param profileApi: The ProfileApi (ready, records).
   * :param finder: The ProviderFinder (origin).
   */
  constructor(api, profileApi, finder) {
    this.api = api;
    this.profileApi = profileApi;
    this.finder = finder;
    this.last = null;
  }

  /** :return: [{name, strength?, qty?}] from a prescription record copy's summary. */
  static itemsOf(record) {
    const summary = record && record.summary || {};
    const list = Array.isArray(summary.items) ? summary.items : Array.isArray(summary.medicines) ? summary.medicines : [];
    return list.map((m) => {
      const item = {name: String(m.medicine || m.name || "").trim().slice(0, 80)};
      if (m.strength) {
        item.strength = String(m.strength).slice(0, 40);
      }
      const qty = Number(m.qty ?? m.quantity);
      if (Number.isInteger(qty) && qty >= 1 && qty <= 1000) {
        item.qty = qty;
      }
      return item;
    }).filter((item) => item.name.length >= 2).slice(0, 12);
  }

  /** :return: The items to check and where they came from, or {reason}. */
  async listFrom(args) {
    if (Array.isArray(args.items) && args.items.length) {
      return {items: args.items.slice(0, 12).map((i) => ({name: i.name, ...(i.strength ? {strength: i.strength} : {}), ...(i.qty ? {qty: i.qty} : {})})), source: "the list given"};
    }
    if (!this.api.patient()) {
      return {reason: this.api.constructor.SIGN_IN_FIRST};
    }
    const missing = await this.profileApi.ready();
    if (missing) {
      return {reason: missing.reason};
    }
    const mine = () => (this.profileApi.records || []).filter((r) => r.kind === "prescription" && !r.superseded);
    if (args.rxCode && !mine().some((r) => r.issuerRef === args.rxCode)) {
      await this.profileApi.load(null, true);
    }
    const rx = mine();
    const record = args.rxCode ? rx.find((r) => r.issuerRef === args.rxCode) : rx.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
    if (!record) {
      return {reason: args.rxCode ? `No prescription ${args.rxCode} in your profile.` : "No prescription in your profile. Give the medicines as items."};
    }
    const items = MedicineFinder.itemsOf(record);
    return items.length ? {items, source: `prescription ${record.issuerRef}`, rxCode: record.issuerRef} : {reason: "That prescription copy lists no medicines. Give them as items."};
  }

  /**
   * website_find_medicines.
   *
   * :param args: {rxCode?} or {items?}.
   * :return: The three options, short.
   */
  async find(args = {}) {
    const list = await this.listFrom(args);
    if (list.reason) {
      return {ok: false, reason: list.reason};
    }
    const from = await this.finder.origin(undefined);
    const shops = [];
    const unavailable = [];
    await Promise.all(HubData.PHARMACIES.map(async (org) => {
      const answer = await this.api.call(org, "POST", "check_list", {auth: false, body: {items: list.items}, what: "Medicine stock check (public)"});
      if (!answer.ok) {
        unavailable.push({name: HubData.nameOf(org), reason: answer.reason});
        return;
      }
      const d = answer.data;
      shops.push({
        org, name: d.pharmacy || HubData.nameOf(org), address: d.address,
        km: from && Number.isFinite(d.lat) && Number.isFinite(d.lon) ? ProviderFinder.km(from, d) : null,
        items: (d.items || []).map((i) => ({inStock: Boolean(i.inStock), band: i.band, price: i.price, priceCents: i.priceCents, alternative: i.alternative ? i.alternative.product : undefined})),
      });
    }));
    shops.sort((a, b) => (a.km ?? 1e9) - (b.km ?? 1e9));
    const names = list.items.map((i) => [i.name, i.strength].filter(Boolean).join(" "));
    const has = (shop, k) => shop.items[k] && shop.items[k].inStock;
    const full = shops.filter((shop) => names.every((_, k) => has(shop, k)));
    const total = (shop, ks) => ks.reduce((sum, k) => sum + (shop.items[k].priceCents || 0), 0);
    const euro = (cents) => `€${(cents / 100).toFixed(2)}`;
    const whole = (shop) => shop && {shop: shop.name, km: shop.km, address: shop.address, total: euro(total(shop, names.map((_, k) => k)))};
    // The covering set whose farthest shop is nearest (then the fewest shops).
    let best = null;
    for (let mask = 1; mask < 1 << shops.length; mask += 1) {
      const set = shops.filter((_, s) => mask & (1 << s));
      if (!names.every((_, k) => set.some((shop) => has(shop, k)))) {
        continue;
      }
      const far = Math.max(...set.map((shop) => shop.km ?? 1e9));
      if (!best || far < best.far || (far === best.far && set.length < best.set.length)) {
        best = {set, far};
      }
    }
    const combination = best ? best.set.map((shop) => {
      const ks = names.map((_, k) => k).filter((k) => has(shop, k) && best.set.find((s) => has(s, k)) === shop);
      return {shop: shop.name, km: shop.km, items: ks.map((k) => names[k]), total: euro(total(shop, ks))};
    }).filter((part) => part.items.length) : null;
    const nearestAll = full[0] || null;
    const result = {
      ok: true, source: list.source, items: names, distanceFrom: from ? from.from : "unknown (no home address)", distanceNote: from && from.note ? from.note : undefined,
      nearestWithAll: whole(nearestAll) || null,
      nearestCombination: combination,
      fartherWithAll: whole(full.find((shop) => shop !== nearestAll && (shop.km ?? 0) >= (nearestAll.km ?? 0))) || null,
      missingEverywhere: names.filter((_, k) => !shops.some((shop) => has(shop, k))),
      unavailable,
    };
    this.last = {...result, shops: shops.map((shop) => ({name: shop.name, km: shop.km, address: shop.address, items: shop.items.map((i, k) => ({...i, name: names[k]}))}))};
    return this.api.safe(result);
  }
}
