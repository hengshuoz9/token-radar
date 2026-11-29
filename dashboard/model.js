// Lumen model (lumen-2). One snapshot in, one ranked launch board out.
//
// Implied value is what a token would be worth if this record stayed as it is.
// It is fitted from the snapshot's own live tokens, never from a list of names:
//
//   size     = exp(a + b * ln(TVL))          a, b from live mcap/TVL
//   category = that category's median residual, when at least 4 tokens trade there, else 1
//   growth   = 1 + clamp(change_7d, -40, 60) / 100 * 0.55, or 0.94 when unreported
//   tenure   = 0.62 + 0.38 * min(age, 900) / 900, or 0.85 when the listing day is absent
//   reach    = 1 + min(extra chains, 6) * 0.025
//   implied  = round(TVL * size * category * growth * tenure * reach)
//
// The sealed watchlist is the floor. Above that floor, a pre-token protocol the
// list leaves out stays off the board: the parent link that removed it is not in
// the file. Below the floor, the same published tests (category, version marker,
// wrapped/staked/staking, exchange prefix) decide who joins.

(function (root) {
  'use strict';

  var MODEL = {
    version: 'lumen-2',
    ratio_min: 0.02,
    ratio_max: 8,
    min_comp_tvl: 5000000,
    min_comps: 4,
    growth_floor: -40,
    growth_cap: 60,
    growth_weight: 0.55,
    missing_growth: 0.94,
    tenure_floor: 0.62,
    tenure_span: 0.38,
    tenure_days: 900,
    unknown_tenure: 0.85,
    reach_step: 0.025,
    reach_extra_cap: 6,
    implied_cap: 100000000000000
  };

  var EXCLUDED_CATEGORY = {
    Bridge: true,
    'Canonical Bridge': true,
    'Liquid Staking': true,
    'Liquid Restaking': true,
    'Restaked BTC': true,
    CEX: true
  };

  var VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
  var PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
  var EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

  var GAS_RULES = [
    { test: /solana|sui|aptos|ton|near|sei|starknet/, usd: 1 },
    { test: /base|arbitrum|optimism|polygon|bsc|bnb|avalanche|scroll|linea|blast|mantle|zksync|zora|mode|manta/, usd: 3 },
    { test: /ethereum|bitcoin/, usd: 12 }
  ];

  function round6(n) {
    return Math.round(n * 1e6) / 1e6;
  }

  function round8(n) {
    return Math.round(n * 1e8) / 1e8;
  }

  function isPreToken(p) {
    return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
  }

  function categoryOf(p) {
    return p.category === null || p.category === undefined || p.category === '' ? 'Uncategorized' : p.category;
  }

  function failsVisibleRule(p) {
    if (EXCLUDED_CATEGORY[p.category] === true) return true;
    var name = p.name || '';
    if (VERSIONED.test(name)) return true;
    if (PRODUCT_WORD.test(name)) return true;
    if (EXCHANGE_PREFIX.test(name)) return true;
    return false;
  }

  function ageDays(asOf, listed) {
    if (listed === null || listed === undefined || listed === '') return null;
    var a = Date.parse(asOf + 'T00:00:00Z');
    var b = Date.parse(listed + 'T00:00:00Z');
    if (!isFinite(a) || !isFinite(b)) return null;
    return Math.max(0, Math.floor((a - b) / 86400000));
  }

  function median(values) {
    var s = values.slice().sort(function (a, b) { return a - b; });
    var n = s.length;
    if (n === 0) return null;
    if (n % 2 === 1) return s[(n - 1) / 2];
    return (s[n / 2 - 1] + s[n / 2]) / 2;
  }

  // Live tokens the curve is allowed to learn from. Integers only, so a later
  // JSON round-trip refits the same line.
  function compPoints(protocols) {
    var out = [];
    for (var i = 0; i < protocols.length; i++) {
      var p = protocols[i];
      if (isPreToken(p)) continue;
      if (p.category === 'CEX') continue;
      if (!(p.mcap_usd > 0) || !(p.tvl_usd >= MODEL.min_comp_tvl)) continue;
      var ratio = p.mcap_usd / p.tvl_usd;
      if (ratio < MODEL.ratio_min || ratio > MODEL.ratio_max) continue;
      out.push({
        slug: p.slug,
        category: categoryOf(p),
        tvl: p.tvl_usd,
        mcap: p.mcap_usd
      });
    }
    out.sort(function (a, b) {
      if (a.tvl !== b.tvl) return a.tvl - b.tvl;
      if (a.slug < b.slug) return -1;
      if (a.slug > b.slug) return 1;
      return 0;
    });
    return out;
  }

  function fitSizeCurve(points) {
    var n = points.length;
    if (n < 2) throw new Error('lumen: not enough live tokens to fit a size curve');
    var sx = 0;
    var sy = 0;
    var logs = new Array(n);
    var logRatios = new Array(n);
    for (var i = 0; i < n; i++) {
      logs[i] = Math.log(points[i].tvl);
      logRatios[i] = Math.log(points[i].mcap / points[i].tvl);
      sx += logs[i];
      sy += logRatios[i];
    }
    var mx = sx / n;
    var my = sy / n;
    var varx = 0;
    var cov = 0;
    for (var j = 0; j < n; j++) {
      var dx = logs[j] - mx;
      varx += dx * dx;
      cov += dx * (logRatios[j] - my);
    }
    if (varx === 0) throw new Error('lumen: live-token TVL has no spread');
    var b = cov / varx;
    var a = my - b * mx;
    return { a: round8(a), b: round8(b), n: n };
  }

  function sizeMultiple(tvl, curve) {
    return Math.exp(curve.a + curve.b * Math.log(tvl));
  }

  function categoryTable(points, curve) {
    var groups = {};
    for (var i = 0; i < points.length; i++) {
      var pt = points[i];
      var residual = (pt.mcap / pt.tvl) / sizeMultiple(pt.tvl, curve);
      var key = pt.category;
      if (groups[key] === undefined) groups[key] = [];
      groups[key].push(residual);
    }
    var keys = Object.keys(groups).sort();
    var out = [];
    for (var k = 0; k < keys.length; k++) {
      var arr = groups[keys[k]];
      if (arr.length < MODEL.min_comps) continue;
      out.push({ category: keys[k], n: arr.length, factor: round6(median(arr)) });
    }
    return out;
  }

  function factorFor(category, table) {
    for (var i = 0; i < table.length; i++) {
      if (table[i].category === category) return table[i];
    }
    return null;
  }

  function growthMultiplier(change) {
    if (change === null || change === undefined || !isFinite(change)) return MODEL.missing_growth;
    var clamped = Math.min(MODEL.growth_cap, Math.max(MODEL.growth_floor, change));
    return 1 + (clamped / 100) * MODEL.growth_weight;
  }

  function tenureMultiplier(age) {
    if (age === null || age === undefined || !isFinite(age)) return MODEL.unknown_tenure;
    var days = Math.min(Math.max(age, 0), MODEL.tenure_days);
    return MODEL.tenure_floor + MODEL.tenure_span * (days / MODEL.tenure_days);
  }

  function reachMultiplier(chainCount) {
    var extra = Math.min(Math.max(chainCount - 1, 0), MODEL.reach_extra_cap);
    return 1 + extra * MODEL.reach_step;
  }

  // The number the board ranks on. `figures` carries the snapshot fields and an age.
  function impliedValue(figures, curve, table) {
    var tvl = figures.tvl_usd;
    var size = sizeMultiple(tvl, curve);
    var hit = factorFor(categoryOf(figures), table);
    var factor = hit === null ? 1 : hit.factor;
    var growth = growthMultiplier(figures.change_7d);
    var tenure = tenureMultiplier(figures.age_days);
    var reach = reachMultiplier(figures.chains ? figures.chains.length : 0);
    var raw = tvl * size * factor * growth * tenure * reach;
    var implied = Math.max(1, Math.min(MODEL.implied_cap, Math.round(raw)));
    return {
      implied_value_usd: implied,
      size_multiple: size,
      category_factor: factor,
      category_comps: hit === null ? 0 : hit.n,
      growth_multiplier: growth,
      tenure_multiplier: tenure,
      reach_multiplier: reach
    };
  }

  function onBoard(p, watch, floor) {
    if (!isPreToken(p)) return false;
    if (watch[p.slug] === true) return true;
    if (p.tvl_usd >= floor) return false;
    return !failsVisibleRule(p);
  }

  function gasUsd(chain) {
    var c = (chain || '').toLowerCase();
    for (var i = 0; i < GAS_RULES.length; i++) {
      if (GAS_RULES[i].test.test(c)) return GAS_RULES[i].usd;
    }
    return 5;
  }

  function capitalUsd(tvl) {
    var raw = tvl / 2000000;
    var clamped = Math.min(500, Math.max(60, raw));
    return Math.round(clamped / 10) * 10;
  }

  function holdDays(age, change) {
    var base;
    if (age === null || age === undefined) base = 21;
    else if (age < 120) base = 45;
    else if (age < 365) base = 30;
    else base = 21;
    if (change !== null && change !== undefined && isFinite(change) && change < -8) return Math.min(base, 14);
    return base;
  }

  function money(n) {
    return '$' + String(n);
  }

  function signedPct(n) {
    var v = Math.round(n * 100) / 100;
    var body = Math.abs(v).toFixed(2);
    if (v > 0) return '+' + body;
    if (v < 0) return '-' + body;
    return '0.00';
  }

  function chainOf(p) {
    return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain';
  }

  function coreAction(p, capital, chain) {
    var c = categoryOf(p).toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) {
      return 'Supply ' + money(capital) + ' of USDC to ' + name + ' on ' + chain + ' and keep the receipt in this wallet.';
    }
    if (c.indexOf('dex') >= 0 || c.indexOf('liquidity manager') >= 0) {
      return 'Add ' + money(capital) + ' of USDC to ' + name + "'s deepest pool on " + chain + ' and keep the LP receipt.';
    }
    if (c.indexOf('basis') >= 0) {
      return 'Open the hedged basis position ' + name + ' shows on ' + chain + ' with ' + money(capital) + ', and add no directional leg.';
    }
    if (c.indexOf('deriv') >= 0 || c.indexOf('perpetual') >= 0) {
      return 'Deposit ' + money(capital) + ' of USDC as margin on ' + name + ' on ' + chain + ' and leave it as free collateral.';
    }
    if (c.indexOf('prediction') >= 0) {
      return 'Deposit ' + money(capital) + ' on ' + name + ' and buy one long-dated market with a small slice of it.';
    }
    if (c.indexOf('rwa') >= 0) {
      return 'Complete ' + name + "'s own eligibility check on " + chain + ', then mint or buy ' + money(capital) + ' of its yield asset.';
    }
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0 || c.indexOf('yield') >= 0) {
      return 'Deposit ' + money(capital) + ' into the first vault ' + name + ' lists on ' + chain + ' and keep the vault shares.';
    }
    if (c.indexOf('payment') >= 0) {
      return 'Fund ' + name + ' on ' + chain + ' with ' + money(capital) + ' and send one real payment back to this wallet.';
    }
    if (c.indexOf('insurance') >= 0) {
      return 'Buy ' + money(capital) + ' of cover from ' + name + ' on ' + chain + ' and keep the policy in this wallet.';
    }
    if (c.indexOf('chain') >= 0) {
      return 'Bridge ' + money(capital) + ' of USDC onto ' + name + ' and use it once inside the chain\'s own app.';
    }
    return 'Deposit ' + money(capital) + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }

  function secondAction(p, probe, chain) {
    var c = categoryOf(p).toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) {
      return 'Borrow ' + money(probe) + ' against that deposit on ' + name + ' and leave the debt open so the account has both sides.';
    }
    if (c.indexOf('dex') >= 0 || c.indexOf('liquidity manager') >= 0) {
      return 'Swap ' + money(probe) + ' once through ' + name + ' on ' + chain + ', then add the asset you received back to the same pool.';
    }
    if (c.indexOf('basis') >= 0) {
      return 'Rebalance the hedge once, moving ' + money(probe) + ', so the position matches the basis ' + name + ' displays.';
    }
    if (c.indexOf('deriv') >= 0 || c.indexOf('perpetual') >= 0) {
      return 'Open a ' + money(probe) + ' position on ' + name + ', close it the same day, and leave the rest of the margin deposited.';
    }
    if (c.indexOf('prediction') >= 0) {
      return 'Sell the market back to ' + money(probe) + ' so the account has both a buy and a sell on ' + name + '.';
    }
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('rwa') >= 0) {
      return 'Compound or claim once inside ' + name + ' if it offers it, then deposit ' + money(probe) + ' more into the same vault.';
    }
    return 'Make one more action ' + name + ' offers on ' + chain + ' (a vote, a small swap, or a second deposit of ' + money(probe) + ').';
  }

  function finishStep(text, cost, time) {
    var s = text + ' Cost: ' + cost + '. Time: ' + time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + ' Record the transaction.';
    return s;
  }

  // Six concrete steps. Capital, gas, hold and the words come from this row's own figures.
  function farmPlan(p) {
    var chain = chainOf(p);
    var chains = p.chains ? p.chains.length : 0;
    var gas = gasUsd(chain);
    var capital = capitalUsd(p.tvl_usd);
    var probe = Math.max(20, Math.round((capital * 0.2) / 10) * 10);
    var age = p.age_days === undefined ? null : p.age_days;
    var change = p.change_7d === undefined ? null : p.change_7d;
    var hold = holdDays(age, change);
    var weeks = Math.max(1, Math.round(hold / 7));
    var span = chains > 1 ? ' The record spans ' + chains + ' chains; keep the whole position on ' + chain + '.' : '';
    var changeClause;
    if (change === null || change === undefined || !isFinite(change)) {
      changeClause = '7-day TVL is unreported, so treat the first ' + hold + ' days as a trial';
    } else if (change < -8) {
      changeClause = '7-day TVL is ' + signedPct(change) + '%, so review on day ' + hold + ' and leave if the slide continues';
    } else {
      changeClause = '7-day TVL is ' + signedPct(change) + '%, so keep the position through the full ' + hold + ' days';
    }
    var tracked = age === null || age === undefined
      ? 'Listing day is absent on this record'
      : 'This record has been tracked for ' + age + ' days';
    return [
      finishStep(
        'Create a fresh wallet for ' + p.name + ' and write the seed on paper, offline. Put no other funds in it.',
        'nothing',
        '10 minutes'
      ),
      finishStep(
        'Land ' + money(capital) + ' of USDC on ' + chain + ' for ' + p.name + '.' + span,
        money(capital) + ' of capital and about ' + money(gas) + ' of gas',
        '20 minutes'
      ),
      finishStep(
        coreAction(p, capital, chain),
        money(capital) + ' stays in the position, plus about ' + money(gas) + ' of gas',
        '15 minutes'
      ),
      finishStep(
        secondAction(p, probe, chain),
        'about ' + money(probe) + ' moved and ' + money(gas) + ' of gas',
        '15 minutes'
      ),
      finishStep(
        'Once a week, while ' + p.name + ' is open, make one small action (a deposit, a borrow, a swap or a vote). ' + changeClause + '.',
        'about ' + money(gas) + ' of gas a week, ' + money(gas * weeks) + ' over the hold',
        weeks + (weeks === 1 ? ' week' : ' weeks') + ', 10 minutes each'
      ),
      finishStep(
        tracked + '. When the ' + hold + ' days end, or if TVL prints another 20% down week, unwind on ' + p.name + '\'s own page and write the wallet, the dates and every transaction hash in a log. Do not pay anyone to claim.',
        'about ' + money(gas) + ' of gas to exit',
        '15 minutes, after ' + hold + ' days'
      )
    ];
  }

  function byCodeUnit(a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }

  function buildRadar(snapshot) {
    var points = compPoints(snapshot.protocols);
    var curve = fitSizeCurve(points);
    var table = categoryTable(points, curve);
    var watch = {};
    for (var w = 0; w < snapshot.watchlist.length; w++) watch[snapshot.watchlist[w]] = true;

    var chosen = [];
    for (var i = 0; i < snapshot.protocols.length; i++) {
      var p = snapshot.protocols[i];
      if (!onBoard(p, watch, snapshot.floor_usd)) continue;
      var age = ageDays(snapshot.as_of, p.listed_at);
      var figures = {
        category: p.category,
        tvl_usd: p.tvl_usd,
        change_7d: p.change_7d,
        age_days: age,
        chains: p.chains
      };
      var quote = impliedValue(figures, curve, table);
      chosen.push({
        slug: p.slug,
        name: p.name,
        category: p.category,
        chains: p.chains,
        tvl_usd: p.tvl_usd,
        change_7d: p.change_7d,
        listed_at: p.listed_at,
        age_days: age,
        on_watchlist: watch[p.slug] === true,
        implied_value_usd: quote.implied_value_usd,
        size_multiple: quote.size_multiple,
        category_factor: quote.category_factor,
        category_comps: quote.category_comps,
        growth_multiplier: quote.growth_multiplier,
        tenure_multiplier: quote.tenure_multiplier,
        reach_multiplier: quote.reach_multiplier
      });
    }

    chosen.sort(function (a, b) {
      if (a.implied_value_usd !== b.implied_value_usd) return b.implied_value_usd - a.implied_value_usd;
      return byCodeUnit(a.slug, b.slug);
    });

    var board = [];
    var early = 0;
    for (var r = 0; r < chosen.length; r++) {
      var row = chosen[r];
      if (!row.on_watchlist) early += 1;
      var ranked = {
        rank: r + 1,
        slug: row.slug,
        name: row.name,
        category: row.category,
        chains: row.chains,
        tvl_usd: row.tvl_usd,
        change_7d: row.change_7d,
        listed_at: row.listed_at,
        age_days: row.age_days,
        on_watchlist: row.on_watchlist,
        implied_value_usd: row.implied_value_usd,
        size_multiple: row.size_multiple,
        category_factor: row.category_factor,
        category_comps: row.category_comps,
        growth_multiplier: row.growth_multiplier,
        tenure_multiplier: row.tenure_multiplier,
        reach_multiplier: row.reach_multiplier
      };
      ranked.farm_steps = farmPlan(ranked);
      board.push(ranked);
    }

    var live = [];
    for (var j = 0; j < snapshot.protocols.length; j++) {
      var lp = snapshot.protocols[j];
      if (isPreToken(lp) || lp.category === 'CEX' || !(lp.mcap_usd > 0)) continue;
      var lage = ageDays(snapshot.as_of, lp.listed_at);
      var lquote = impliedValue({
        category: lp.category,
        tvl_usd: lp.tvl_usd,
        change_7d: lp.change_7d,
        age_days: lage,
        chains: lp.chains
      }, curve, table);
      live.push({
        slug: lp.slug,
        name: lp.name,
        symbol: lp.symbol,
        category: lp.category,
        tvl_usd: lp.tvl_usd,
        mcap_usd: lp.mcap_usd,
        change_7d: lp.change_7d,
        curve_implied_usd: lquote.implied_value_usd
      });
    }
    live.sort(function (a, b) {
      if (a.mcap_usd !== b.mcap_usd) return b.mcap_usd - a.mcap_usd;
      return byCodeUnit(a.slug, b.slug);
    });
    live = live.slice(0, 18);

    var liveOff = 0;
    for (var k = 0; k < snapshot.protocols.length; k++) {
      if (!isPreToken(snapshot.protocols[k])) liveOff += 1;
    }

    var dataRows = [];
    for (var d = 0; d < board.length; d++) {
      var src = board[d];
      dataRows.push({
        rank: src.rank,
        slug: src.slug,
        name: src.name,
        category: src.category,
        chains: src.chains,
        tvl_usd: src.tvl_usd,
        change_7d: src.change_7d,
        listed_at: src.listed_at,
        age_days: src.age_days,
        on_watchlist: src.on_watchlist,
        implied_value_usd: src.implied_value_usd,
        size_multiple: src.size_multiple,
        category_factor: src.category_factor,
        category_comps: src.category_comps,
        growth_multiplier: src.growth_multiplier,
        tenure_multiplier: src.tenure_multiplier,
        reach_multiplier: src.reach_multiplier
      });
    }

    var radar = {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      model: {
        version: MODEL.version,
        a: curve.a,
        b: curve.b,
        fit_n: curve.n,
        ratio_min: MODEL.ratio_min,
        ratio_max: MODEL.ratio_max,
        min_comps: MODEL.min_comps,
        growth_floor: MODEL.growth_floor,
        growth_cap: MODEL.growth_cap,
        growth_weight: MODEL.growth_weight,
        missing_growth: MODEL.missing_growth,
        tenure_floor: MODEL.tenure_floor,
        tenure_span: MODEL.tenure_span,
        tenure_days: MODEL.tenure_days,
        unknown_tenure: MODEL.unknown_tenure,
        reach_step: MODEL.reach_step,
        reach_extra_cap: MODEL.reach_extra_cap
      },
      categories: table,
      points: points,
      watchlist_size: snapshot.watchlist.length,
      board_size: board.length,
      early_size: early,
      live_off: liveOff,
      rows: dataRows,
      live: live
    };

    return { board: board, radar: radar, curve: curve, table: table };
  }

  var api = {
    MODEL: MODEL,
    isPreToken: isPreToken,
    ageDays: ageDays,
    compPoints: compPoints,
    fitSizeCurve: fitSizeCurve,
    sizeMultiple: sizeMultiple,
    categoryTable: categoryTable,
    growthMultiplier: growthMultiplier,
    tenureMultiplier: tenureMultiplier,
    reachMultiplier: reachMultiplier,
    impliedValue: impliedValue,
    farmPlan: farmPlan,
    buildRadar: buildRadar
  };

  root.RadarModel = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
